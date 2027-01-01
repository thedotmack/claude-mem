
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync, mkdirSync, rmSync, existsSync, statSync, openSync, closeSync, readFileSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { logger } from "../../utils/logger.js";
import { resolveDataDir } from "../../shared/paths.js";
import { resolveTreeSitterBinPath } from "./tree-sitter-bin-path.js";
import { detectLanguage } from "./language-map.js";

// Lives in tree-sitter-bin-path.ts so the file-context hook can check for the
// CLI without bundling the parser; re-exported for existing importers.
export { resolveTreeSitterBinPath };

const _require = typeof __filename !== 'undefined'
  ? createRequire(__filename)
  : createRequire(import.meta.url);

export interface CodeSymbol {
  name: string;
  /** Legacy lookup name for a method whose overload identity includes parameters. */
  shortName?: string;
  kind: "function" | "class" | "method" | "interface" | "type" | "const" | "variable" | "export" | "struct" | "enum" | "trait" | "impl" | "property" | "getter" | "setter" | "mixin" | "namespace" | "section" | "code" | "metadata" | "reference" | "macro" | "variant";
  signature: string;
  jsdoc?: string;
  lineStart: number;
  lineEnd: number;
  /** Disjoint declaration/body ranges when one symbol is not contiguous. */
  unfoldRanges?: { lineStart: number; lineEnd: number; columnStart: number; columnEnd: number }[];
  parent?: string;
  exported: boolean;
  children?: CodeSymbol[];
}

export interface FoldedFile {
  filePath: string;
  language: string;
  symbols: CodeSymbol[];
  imports: string[];
  totalLines: number;
  foldedTokenEstimate: number;
}

const GRAMMAR_PACKAGES: Record<string, string> = {
  javascript: "tree-sitter-javascript",
  typescript: "tree-sitter-typescript/typescript",
  tsx: "tree-sitter-typescript/tsx",
  python: "tree-sitter-python",
  go: "tree-sitter-go",
  rust: "tree-sitter-rust",
  ruby: "tree-sitter-ruby",
  java: "tree-sitter-java",
  c: "tree-sitter-c",
  cpp: "tree-sitter-cpp",
  kotlin: "tree-sitter-kotlin",
  swift: "tree-sitter-swift",
  php: "tree-sitter-php/php",
  lua: "@tree-sitter-grammars/tree-sitter-lua",
  scala: "tree-sitter-scala",
  bash: "tree-sitter-bash",
  haskell: "tree-sitter-haskell",
  zig: "@tree-sitter-grammars/tree-sitter-zig",
  css: "tree-sitter-css",
  scss: "tree-sitter-scss",
  toml: "@tree-sitter-grammars/tree-sitter-toml",
  yaml: "@tree-sitter-grammars/tree-sitter-yaml",
  sql: "@derekstride/tree-sitter-sql",
  markdown: "@tree-sitter-grammars/tree-sitter-markdown",
  pascal: "tree-sitter-delphi",
};

const GRAMMAR_SUBDIR: Record<string, string> = {
  markdown: "tree-sitter-markdown",
};

// `--lang-name` must match the grammar's exported `tree_sitter_<name>` symbol.
// It equals our language key except where the grammar is named differently.
const GRAMMAR_LANG_NAME: Record<string, string> = {
  pascal: "delphi",
};

function resolveGrammarPath(language: string): string | null {
  const pkg = GRAMMAR_PACKAGES[language];
  if (!pkg) return null;

  const subdir = GRAMMAR_SUBDIR[language];
  if (subdir) {
    try {
      const rootPkgPath = _require.resolve(pkg + "/package.json");
      const resolved = join(dirname(rootPkgPath), subdir);
      if (existsSync(join(resolved, "src"))) return resolved;
    } catch {
      // [ANTI-PATTERN IGNORED]: grammar package not installed is expected for unsupported languages
    }
    return null;
  }

  try {
    const packageJsonPath = _require.resolve(pkg + "/package.json");
    return dirname(packageJsonPath);
  } catch {
    // [ANTI-PATTERN IGNORED]: grammar package not installed is expected for unsupported languages; caller falls back to user grammars or a symbol-less folded view
    return null;
  }
}

// Function-valued variables keep their binding through parentheses and erased
// TypeScript expressions. Index native wrapper edges instead of limiting the
// query to one nesting depth. The only calls unwrapped are React's `forwardRef`
// and `memo`, which return the component they are given; the result of any
// other call is not the function passed to it.
const JS_INITIALIZER_VALUES = '(arrow_function) (function_expression) (generator_function) (parenthesized_expression) (call_expression)';
const TS_INITIALIZER_VALUES = `${JS_INITIALIZER_VALUES} (as_expression) (satisfies_expression) (non_null_expression) (instantiation_expression)`;

function functionInitializerBindings(values: string): string {
  return `
(lexical_declaration kind: ["const" "let"] @signature_prefix (variable_declarator name: (identifier) @name value: [${values}] @initializer_value) @signature_start) @const_func @native_signature
(variable_declaration "var" @signature_prefix (variable_declarator name: (identifier) @name value: [${values}] @initializer_value) @signature_start) @const_func @native_signature
`;
}

const FUNCTION_INITIALIZERS_QUERY = `
[
  (arrow_function body: (_) @initializer_body)
  (function_expression body: (_) @initializer_body)
  (generator_function body: (_) @initializer_body)
] @initializer_function
(parenthesized_expression (expression) @wrapped_initializer) @initializer_wrapper
((call_expression
  function: (_) @react_wrapper
  arguments: (arguments . (expression) @wrapped_initializer)) @initializer_wrapper
  (#match? @react_wrapper "^(React[.])?(forwardRef|memo)$"))
((call_expression
  function: (_) @react_wrapper
  arguments: (arguments . (comment) . (expression) @wrapped_initializer)) @initializer_wrapper
  (#match? @react_wrapper "^(React[.])?(forwardRef|memo)$"))
`;

// A pointer or array typedef nests its name one level per `*` or `[]`. Function
// pointer typedefs stay out of the outline.
const C_NESTED_TYPEDEFS_QUERY = ["pointer", "array"].flatMap(outer => [
  `(${outer}_declarator declarator: (type_identifier) @name)`,
  ...["pointer", "array"].map(inner => `(${outer}_declarator declarator: (${inner}_declarator declarator: (type_identifier) @name))`),
]).map(declarator => `(type_definition type: (_) @aliased_type declarator: ${declarator}) @tdef`).join("\n");

// Functions kept in an object that a name or an export holds, or one object
// deeper. Options passed to a call stay out of the outline. Holders and objects
// are joined in buildSymbols: spelling out every wrapper here more than doubles
// the time tree-sitter takes to compile the query, which happens for each file.
function objectFunctions(values: string): string {
  return `
(variable_declarator value: [${values}] @object_value)
(assignment_expression right: [${values}] @object_value)
(export_statement value: [${values}] @object_value)
(object (pair value: [${values}] @object_value)) @outer_object
(object (pair key: (_) @name value: [
  (arrow_function body: (_) @signature_body)
  (function_expression body: (_) @signature_body)
  (generator_function body: (_) @signature_body)
]) @method @native_signature) @holding_object
`;
}

const QUERIES: Record<string, string> = {
  jsts: `
(decorator) @doc_prefix
(export_statement declaration: (_) @unfold_inner) @unfold_outer
[
  (as_expression (expression) @wrapped_initializer)
  (satisfies_expression (expression) @wrapped_initializer)
  (non_null_expression (expression) @wrapped_initializer)
  (instantiation_expression (expression) @wrapped_initializer)
] @initializer_wrapper
(assignment_expression left: [(identifier) (member_expression) (subscript_expression)] @name right: [
  (arrow_function body: (_) @signature_body)
  (function_expression body: (_) @signature_body)
  (generator_function body: (_) @signature_body)
  (parenthesized_expression [
    (arrow_function body: (_) @signature_body)
    (function_expression body: (_) @signature_body)
    (generator_function body: (_) @signature_body)
  ])
]) @func @native_signature
(function_declaration name: (identifier) @name body: (_) @signature_body) @func @native_signature
(ambient_declaration (function_signature name: (identifier) @name)) @ts_signature
(program [(function_signature name: (identifier) @name) @ts_signature (export_statement declaration: (function_signature name: (identifier) @name) @ts_signature)]) @ts_overload
(statement_block [(function_signature name: (identifier) @name) @ts_signature (export_statement declaration: (function_signature name: (identifier) @name) @ts_signature)]) @ts_overload
(class_body (method_signature (["get" "set"] @accessor)? name: [(property_identifier) (private_property_identifier) (string) (number) (computed_property_name)] @name) @method @native_signature) @ts_overload
(class_body (method_signature) @terminated_signature . (comment)* . [";" ","] @signature_terminator)
(generator_function_declaration name: (identifier) @name body: (_) @signature_body) @func @native_signature
(export_statement "default" @name value: [
  (arrow_function body: (_) @signature_body)
  (function_expression body: (_) @signature_body)
  (generator_function body: (_) @signature_body)
  (parenthesized_expression [
    (arrow_function body: (_) @signature_body)
    (function_expression body: (_) @signature_body)
    (generator_function body: (_) @signature_body)
  ])
]) @func @native_signature
(export_statement "default" @name value: [
  (class body: (_) @signature_body) @named_class
  (parenthesized_expression (class body: (_) @signature_body) @named_class)
]) @cls @native_signature
(class body: (_) @signature_body) @anonymous_class @native_signature
(lexical_declaration kind: ["const" "let"] @signature_prefix (variable_declarator name: (identifier) @name value: [(class body: (_) @signature_body) @named_class (parenthesized_expression (class body: (_) @signature_body) @named_class)]) @cls @signature_start) @native_signature
(variable_declaration "var" @signature_prefix (variable_declarator name: (identifier) @name value: [(class body: (_) @signature_body) @named_class (parenthesized_expression (class body: (_) @signature_body) @named_class)]) @cls @signature_start) @native_signature
(lexical_declaration . ["const" "let"] . (variable_declarator value: [(class) (parenthesized_expression (class))]) @unfold_inner . ";"? .) @unfold_outer
(variable_declaration . "var" . (variable_declarator value: [(class) (parenthesized_expression (class))]) @unfold_inner . ";"? .) @unfold_outer
(assignment_expression left: [(identifier) (member_expression)] @name right: [(class body: (_) @signature_body) @named_class (parenthesized_expression (class body: (_) @signature_body) @named_class)]) @cls @native_signature
${functionInitializerBindings(TS_INITIALIZER_VALUES)}
${objectFunctions("(object) (parenthesized_expression) (as_expression) (satisfies_expression)")}
${FUNCTION_INITIALIZERS_QUERY}
(class_declaration name: (type_identifier) @name body: (_)? @signature_body) @cls @native_signature
(abstract_class_declaration name: (type_identifier) @name body: (_)? @signature_body) @cls @native_signature
(class_body (method_definition (["get" "set"] @accessor)? name: [(property_identifier) (private_property_identifier) (string) (number) (computed_property_name)] @name body: (_) @signature_body) @method @native_signature) @ts_method_scope
(object (method_definition (["get" "set"] @accessor)? name: [(property_identifier) (string) (number) (computed_property_name)] @name body: (_) @signature_body) @method @native_signature)
(abstract_method_signature (["get" "set"] @accessor)? name: [(property_identifier) (private_property_identifier) (string) (number) (computed_property_name)] @name) @method @native_signature
(class_body (abstract_method_signature) @terminated_signature . (comment)* . [";" ","] @signature_terminator)
(public_field_definition name: (_) @name value: [(arrow_function body: (_) @signature_body) (function_expression body: (_) @signature_body) (generator_function body: (_) @signature_body)]) @method @native_signature
(public_field_definition name: (_) @name value: (parenthesized_expression [(arrow_function body: (_) @signature_body) (function_expression body: (_) @signature_body) (generator_function body: (_) @signature_body)])) @method @native_signature
(interface_declaration name: (type_identifier) @name body: (_)? @signature_body) @iface @native_signature
(type_alias_declaration name: (type_identifier) @name) @tdef
(enum_declaration name: (identifier) @name body: (_)? @signature_body) @enm @native_signature
(internal_module name: (_) @name) @namespace_def
(module name: (_) @name) @namespace_def
(interface_body (method_signature (["get" "set"] @accessor)? name: [(property_identifier) (string) (number) (computed_property_name)] @name) @method @native_signature)
(import_statement) @imp
(export_statement) @exp
(program (export_statement !source (export_clause (export_specifier name: (identifier) @exported_name))))
(program (export_statement "default" value: (identifier) @exported_name))
(export_statement source: (_)) @imp
`,

  // Plain JavaScript: the tree-sitter-javascript grammar has no type_identifier,
  // interface_declaration, type_alias_declaration or enum_declaration nodes, so it
  // cannot share the jsts query — tree-sitter aborts query compilation on the first
  // unknown node type. Class names are (identifier) here, not (type_identifier).
  js: `
(decorator) @doc_prefix
(export_statement declaration: (_) @unfold_inner) @unfold_outer
(assignment_expression left: [(identifier) (member_expression) (subscript_expression)] @name right: [
  (arrow_function body: (_) @signature_body)
  (function_expression body: (_) @signature_body)
  (generator_function body: (_) @signature_body)
  (parenthesized_expression [
    (arrow_function body: (_) @signature_body)
    (function_expression body: (_) @signature_body)
    (generator_function body: (_) @signature_body)
  ])
]) @func @native_signature
(function_declaration name: (identifier) @name body: (_) @signature_body) @func @native_signature
(generator_function_declaration name: (identifier) @name body: (_) @signature_body) @func @native_signature
(export_statement "default" @name value: [
  (arrow_function body: (_) @signature_body)
  (function_expression body: (_) @signature_body)
  (generator_function body: (_) @signature_body)
  (parenthesized_expression [
    (arrow_function body: (_) @signature_body)
    (function_expression body: (_) @signature_body)
    (generator_function body: (_) @signature_body)
  ])
]) @func @native_signature
(export_statement "default" @name value: [
  (class body: (_) @signature_body) @named_class
  (parenthesized_expression (class body: (_) @signature_body) @named_class)
]) @cls @native_signature
(class body: (_) @signature_body) @anonymous_class @native_signature
(lexical_declaration kind: ["const" "let"] @signature_prefix (variable_declarator name: (identifier) @name value: [(class body: (_) @signature_body) @named_class (parenthesized_expression (class body: (_) @signature_body) @named_class)]) @cls @signature_start) @native_signature
(variable_declaration "var" @signature_prefix (variable_declarator name: (identifier) @name value: [(class body: (_) @signature_body) @named_class (parenthesized_expression (class body: (_) @signature_body) @named_class)]) @cls @signature_start) @native_signature
(lexical_declaration . ["const" "let"] . (variable_declarator value: [(class) (parenthesized_expression (class))]) @unfold_inner . ";"? .) @unfold_outer
(variable_declaration . "var" . (variable_declarator value: [(class) (parenthesized_expression (class))]) @unfold_inner . ";"? .) @unfold_outer
(assignment_expression left: [(identifier) (member_expression)] @name right: [(class body: (_) @signature_body) @named_class (parenthesized_expression (class body: (_) @signature_body) @named_class)]) @cls @native_signature
${functionInitializerBindings(JS_INITIALIZER_VALUES)}
${objectFunctions("(object) (parenthesized_expression)")}
${FUNCTION_INITIALIZERS_QUERY}
(class_declaration name: (identifier) @name body: (_)? @signature_body) @cls @native_signature
(method_definition (["get" "set"] @accessor)? name: [(property_identifier) (private_property_identifier) (string) (number) (computed_property_name)] @name body: (_) @signature_body) @method @native_signature
(field_definition property: (_) @name value: [(arrow_function body: (_) @signature_body) (function_expression body: (_) @signature_body) (generator_function body: (_) @signature_body)]) @method @native_signature
(field_definition property: (_) @name value: (parenthesized_expression [(arrow_function body: (_) @signature_body) (function_expression body: (_) @signature_body) (generator_function body: (_) @signature_body)])) @method @native_signature
(import_statement) @imp
(export_statement) @exp
(program (export_statement !source (export_clause (export_specifier name: (identifier) @exported_name))))
(program (export_statement "default" value: (identifier) @exported_name))
(export_statement source: (_)) @imp
`,

  python: `
(decorator) @doc_prefix
(decorated_definition definition: (_) @decorated_inner) @decorated_outer
(decorated_definition (decorator (identifier) @python_property_factory) definition: (function_definition) @python_accessor_definition)
(decorated_definition (decorator (attribute attribute: (identifier) @python_property_accessor)) definition: (function_definition) @python_accessor_definition)
(function_definition name: (identifier) @name type_parameters: (_)? @sig_end parameters: (_) @sig_end return_type: (_)? @sig_end body: (block) @body) @func
(module (expression_statement (assignment left: (identifier) @name right: [(lambda "lambda" @sig_end parameters: (_)? @sig_end) (parenthesized_expression (lambda "lambda" @sig_end parameters: (_)? @sig_end))]) @const_func))
(class_definition name: (identifier) @name type_parameters: (_)? @sig_end superclasses: (_)? @sig_end body: (block) @body) @cls
(type_alias_statement left: (type [(identifier) @name (generic_type . (identifier) @name)])) @tdef
(block . (expression_statement [(string) @python_docstring (concatenated_string (string) @python_docstring)])) @python_docstring_body
(import_statement) @imp
(import_from_statement) @imp
(future_import_statement) @imp
`,

  go: `
(function_declaration name: (identifier) @name body: (_)? @signature_body) @func @native_signature
(source_file (var_declaration (var_spec name: (identifier) @name value: (expression_list . (func_literal body: (_) @signature_body) .))) @const_func @native_signature)
(source_file (var_declaration (var_spec_list (var_spec name: (identifier) @name value: (expression_list . (func_literal body: (_) @signature_body) .)) @const_func @native_signature)))
(method_declaration receiver: (parameter_list (parameter_declaration type: (_) @receiver)) name: (field_identifier) @name body: (_)? @signature_body) @method @native_signature
(type_declaration (type_spec name: (type_identifier) @name)) @tdef
(type_declaration (type_alias name: (type_identifier) @name)) @tdef
(type_declaration "(" (type_spec name: (type_identifier) @name) @tdef)
(type_declaration "(" (type_alias name: (type_identifier) @name) @tdef)
(type_declaration "(") @go_type_group
(interface_type (method_elem name: (field_identifier) @name) @method @native_signature)
(import_declaration) @imp
`,

  rust: `
(attribute_item) @doc_prefix
(_ (attribute_item) @unfold_prefix . [(line_comment) (block_comment)]* . (_) @unfold_inner)
(function_item name: (identifier) @name body: (_) @signature_body) @func @native_signature
(struct_item name: (type_identifier) @name body: (field_declaration_list)? @signature_body) @struct_def @native_signature
(enum_item name: (type_identifier) @name body: (_)? @signature_body) @enm @native_signature
(trait_item name: (type_identifier) @name body: (_)? @signature_body) @trait_def @native_signature
(impl_item trait: (_)? @implemented_trait type: (_) @name body: (_)? @signature_body) @impl_def @native_signature
(function_signature_item name: (identifier) @name) @rust_signature
(associated_type name: (type_identifier) @name) @tdef
(type_item name: (type_identifier) @name) @tdef
(union_item name: (type_identifier) @name body: (_)? @signature_body) @struct_def @native_signature
(trait_item body: (declaration_list (const_item name: (identifier) @name) @const_def))
(impl_item body: (declaration_list (const_item name: (identifier) @name) @const_def))
(macro_definition name: (identifier) @name) @macro_def
(enum_variant name: (identifier) @name body: (field_declaration_list)? @signature_body) @variant @native_signature
(mod_item name: (identifier) @name) @namespace_def
(use_declaration) @imp
(extern_crate_declaration) @imp
`,

  // Only the Ruby calls that load code are imports, and only without a
  // receiver: `YAML.load(text)` and `items.each do … end` are not.
  ruby: `
(comment) @doc_block
((call !receiver method: (identifier) @sorbet_method block: (_)) @doc_prefix (#eq? @sorbet_method "sig"))
(method name: (_) @name parameters: (_)? @sig_end) @func
(singleton_method object: (_) @receiver name: (_) @name parameters: (_)? @sig_end) @method
(singleton_class value: (self)) @singleton_scope
(class name: [(constant) (scope_resolution)] @name superclass: (_)? @sig_end) @cls
(module name: [(constant) (scope_resolution)] @name) @cls
(assignment left: [(constant) (scope_resolution)] @name right: (lambda "->" @sig_end parameters: (_)? @sig_end)) @const_func
((assignment left: [(constant) (scope_resolution)] @name right: (call !receiver method: (identifier) @lambda_method @sig_end block: (_))) @const_func (#match? @lambda_method "^(lambda|proc)$"))
((assignment left: [(constant) (scope_resolution)] @name right: (call receiver: [(constant) (scope_resolution)] @class_factory method: (identifier) @class_factory_method @sig_end arguments: (_)? @sig_end block: (_))) @cls
  (#match? @class_factory "^(::)?(Class|Module|Struct|Data)$") (#match? @class_factory_method "^(new|define)$"))
((call !receiver method: (identifier) @name) @imp (#match? @name "^(require|require_relative|load|autoload)$"))
`,

  java: `
(method_declaration name: (identifier) @name parameters: (formal_parameters) @overload_parameters body: (_)? @signature_body) @method @native_signature
(constructor_declaration name: (identifier) @name parameters: (formal_parameters) @parameters body: (_) @signature_body) @ctor @native_signature
(record_declaration
  parameters: (formal_parameters) @parameters
  body: (class_body
    (compact_constructor_declaration name: (identifier) @name body: (_) @signature_body) @ctor @native_signature))
(class_declaration name: (identifier) @name body: (_)? @signature_body) @cls @native_signature
(record_declaration name: (identifier) @name body: (_)? @signature_body) @cls @native_signature
(interface_declaration name: (identifier) @name body: (_)? @signature_body) @iface @native_signature
(annotation_type_declaration name: (identifier) @name body: (_) @signature_body) @iface @native_signature
(annotation_type_element_declaration name: (identifier) @name) @method @native_signature
(enum_declaration name: (identifier) @name body: (_)? @signature_body) @enm @native_signature
(object_creation_expression (class_body) @signature_body) @anonymous_class @native_signature
(enum_constant body: (class_body) @signature_body) @anonymous_class @native_signature
(import_declaration) @imp
`,

  c: `
(_ [(struct_specifier) (union_specifier) (enum_specifier)] @terminated_signature . (comment)* . ";" @signature_terminator)
(function_definition body: (_)? @signature_body) @func @native_signature
(function_declarator declarator: [(identifier) @function_name (parenthesized_declarator (identifier) @function_name)]) @c_named_function
(function_declarator declarator: (function_declarator declarator: (identifier) @macro_return_type parameters: (parameter_list . (parameter_declaration . type: (type_identifier) @function_name .) .))) @c_named_function
(declaration declarator: (_) @c_declarator) @c_declaration
(parameter_list) @c_nonfunction_scope
(init_declarator) @c_nonfunction_scope
(type_definition type: (_) @aliased_type declarator: (type_identifier) @name) @tdef
(struct_specifier name: (type_identifier) @name body: (field_declaration_list)) @struct_def
(union_specifier name: (type_identifier) @name body: (field_declaration_list)) @struct_def
(enum_specifier name: (type_identifier) @name body: (enumerator_list)) @enm
(preproc_function_def name: (identifier) @name value: (_)? @signature_body) @macro_def @native_signature
(preproc_include) @imp
${C_NESTED_TYPEDEFS_QUERY}
`,

  // Conversion functions use operator_cast, not function_declarator. Keep
  // their full declarator, including the target type and any qualification.
  cpp: `
(template_declaration "template" @doc_prefix_start parameters: (_) @doc_prefix)
(_ [(class_specifier) (struct_specifier) (union_specifier) (enum_specifier)] @terminated_signature . (comment)* . ";" @signature_terminator)
(function_definition body: (_)? @signature_body) @func @native_signature
(function_declarator declarator: [(identifier) (field_identifier) (qualified_identifier) (destructor_name) (operator_name) (template_function) (template_method)] @function_name) @c_named_function
(function_declarator declarator: (parenthesized_declarator [(identifier) (field_identifier) (qualified_identifier)] @function_name)) @c_named_function
(function_declarator declarator: (function_declarator declarator: (identifier) @macro_return_type parameters: (parameter_list . (parameter_declaration . type: (type_identifier) @function_name .) .))) @c_named_function
(operator_cast) @function_name @c_named_function
${C_NESTED_TYPEDEFS_QUERY}
(function_definition declarator: (qualified_identifier) @function_name @c_named_function)
(declaration declarator: (_) @c_declarator) @c_declaration
(field_declaration declarator: (_) @c_declarator) @c_declaration
(template_declaration (declaration) @decorated_inner) @decorated_outer
(template_declaration [(declaration) (function_definition) (template_declaration) (class_specifier) (struct_specifier) (alias_declaration) (concept_definition)] @unfold_inner) @unfold_outer
(translation_unit (declaration declarator: (init_declarator declarator: (identifier) @name value: (lambda_expression body: (_) @signature_body))) @const_func @native_signature)
(namespace_definition body: (declaration_list (declaration declarator: (init_declarator declarator: (identifier) @name value: (lambda_expression body: (_) @signature_body))) @const_func @native_signature))
(alias_declaration name: (type_identifier) @name) @tdef
(concept_definition name: (identifier) @name) @tdef
(parameter_list) @c_nonfunction_scope
(init_declarator) @c_nonfunction_scope
(type_definition type: (_) @aliased_type declarator: (type_identifier) @name) @tdef
(class_specifier name: [(type_identifier) (template_type) (qualified_identifier)] @name body: (field_declaration_list)) @cls
(struct_specifier name: [(type_identifier) (template_type) (qualified_identifier)] @name body: (field_declaration_list)) @struct_def
(union_specifier name: [(type_identifier) (qualified_identifier)] @name body: (field_declaration_list)) @struct_def
(enum_specifier name: [(type_identifier) (qualified_identifier)] @name body: (enumerator_list)) @enm
(namespace_definition name: (_) @name) @namespace_def
(preproc_function_def name: (identifier) @name value: (_)? @signature_body) @macro_def @native_signature
(preproc_include) @imp
`,

  kotlin: `
(secondary_constructor (function_value_parameters) @parameters "{"? @signature_body) @kotlin_ctor @native_signature
(function_declaration [(user_type) (nullable_type) (parenthesized_type)]? @overload_receiver (simple_identifier) @name (function_value_parameters)? @overload_parameters (function_body)? @signature_body) @func @native_signature
(class_declaration (type_identifier) @name [(class_body) (enum_class_body)]? @signature_body) @cls @native_signature
(object_declaration (type_identifier) @name (class_body)? @signature_body) @cls @native_signature
(object_literal (class_body) @signature_body) @anonymous_class @native_signature
(source_file (property_declaration (variable_declaration . (simple_identifier) @name) [(lambda_literal (statements)? @signature_body) (anonymous_function (function_body) @signature_body)]) @const_func @native_signature)
(class_body (property_declaration (variable_declaration . (simple_identifier) @name) [(lambda_literal (statements)? @signature_body) (anonymous_function (function_body) @signature_body)]) @const_func @native_signature)
(property_declaration (variable_declaration . (simple_identifier) @name) (getter (function_body)) @signature_body) @property @native_signature
((property_declaration (variable_declaration . (simple_identifier) @name)) @property @native_signature @signature_start
  . [(line_comment) (multiline_comment)]* . (getter (function_body)) @accessor_end . [(line_comment) (multiline_comment)]* . (setter)? @accessor_end)
((property_declaration (variable_declaration . (simple_identifier) @name)) @property @native_signature @signature_start
  . [(line_comment) (multiline_comment)]* . (setter (function_body)) @accessor_end)
(type_alias "typealias" . (type_identifier) @name) @tdef
(import_header) @imp
`,

  // Swift's operator names include anonymous tokens. Anchor after `func` because
  // the native grammar also exposes return types through the name field.
  swift: `
(init_declaration name: "init" @name body: (_)? @signature_body) @swift_init @native_signature
(init_declaration (parameter) @swift_parameter) @swift_parameters
(init_declaration (type_parameters) @swift_generics) @swift_header
(init_declaration (type_constraints) @swift_constraints) @swift_header
(class_body (subscript_declaration "subscript" @name (computed_property) @signature_body) @swift_init @native_signature)
(enum_class_body (subscript_declaration "subscript" @name (computed_property) @signature_body) @swift_init @native_signature)
(protocol_body (subscript_declaration "subscript" @name (computed_property) @signature_body) @swift_init @native_signature @method_requirement)
(subscript_declaration (parameter) @swift_parameter) @swift_parameters
(subscript_declaration (type_parameters) @swift_generics) @swift_header
(subscript_declaration (type_constraints) @swift_constraints) @swift_header
(deinit_declaration "deinit" @name body: (_) @signature_body) @method @native_signature
(source_file (property_declaration (value_binding_pattern) . name: (pattern bound_identifier: (simple_identifier) @name) . (type_annotation)? . value: (lambda_literal (statements)? @signature_body) .) @const_func @native_signature)
(class_body (property_declaration (value_binding_pattern) . name: (pattern bound_identifier: (simple_identifier) @name) . (type_annotation)? . value: (lambda_literal (statements)? @signature_body) .) @const_func @native_signature)
(source_file (property_declaration name: (pattern bound_identifier: (simple_identifier) @name) computed_value: (computed_property) @signature_body) @property @native_signature)
(class_body (property_declaration name: (pattern bound_identifier: (simple_identifier) @name) computed_value: (computed_property) @signature_body) @property @native_signature)
(enum_class_body (property_declaration name: (pattern bound_identifier: (simple_identifier) @name) computed_value: (computed_property) @signature_body) @property @native_signature)
(function_declaration "func" @swift_function . name: _ @name body: (_) @signature_body) @func @native_signature
(protocol_function_declaration "func" @swift_function . name: _ @name) @method @native_signature @method_requirement
[(function_declaration (parameter) @swift_parameter) (protocol_function_declaration (parameter) @swift_parameter)] @swift_parameters
[(function_declaration (type_parameters) @swift_generics) (protocol_function_declaration (type_parameters) @swift_generics)] @swift_header
[(function_declaration (type_constraints) @swift_constraints) (protocol_function_declaration (type_constraints) @swift_constraints)] @swift_header
(class_declaration name: (type_identifier) @name) @cls
(class_declaration declaration_kind: "extension" name: (_) @name) @impl_def
(protocol_declaration name: (type_identifier) @name) @iface
(typealias_declaration name: (type_identifier) @name) @tdef
(associatedtype_declaration name: (type_identifier) @name) @tdef
(macro_declaration "macro" . (simple_identifier) @name definition: (_)? @signature_body) @macro_def @native_signature
(import_declaration) @imp
`,

  php: `
(function_definition name: (name) @name body: (_) @signature_body) @func @native_signature
(program (expression_statement (assignment_expression left: (variable_name) @name right: [(anonymous_function body: (_) @signature_body) (arrow_function body: (_) @signature_body)]) @const_func @native_signature))
(program (expression_statement (assignment_expression right: [(anonymous_function) (arrow_function)]) @unfold_inner) @unfold_outer)
(class_declaration name: (name) @name) @cls
(interface_declaration name: (name) @name) @iface
(trait_declaration name: (name) @name) @trait_def
(enum_declaration name: (name) @name) @enm
(anonymous_class body: (_) @signature_body) @anonymous_class @native_signature
(method_declaration name: (name) @name body: (_)? @signature_body) @method @native_signature
(property_declaration (property_element name: (variable_name) @name) (property_hook_list) @signature_body) @property @native_signature
(namespace_use_declaration) @imp
[(require_expression) (require_once_expression) (include_expression) (include_once_expression)] @imp
`,

  lua: `
(comment) @doc_block
(assignment_statement
  (variable_list . name: [(identifier) (dot_index_expression) (bracket_index_expression)] @name .)
  (expression_list . value: (function_definition parameters: (_) @sig_end) .)) @const_func
(table_constructor (field name: (identifier) @name value: (function_definition parameters: (_) @sig_end)) @const_func) @lua_owner
(table_constructor (field name: (identifier) @lua_table_name value: (table_constructor) @lua_table)) @lua_owner
(assignment_statement
  (variable_list . name: [(identifier) (dot_index_expression) (bracket_index_expression)] @lua_table_name .)
  (expression_list . value: (table_constructor) @lua_table .))
(function_declaration name: (identifier) @name parameters: (_) @sig_end) @func
(function_declaration name: (dot_index_expression) @name parameters: (_) @sig_end) @func
(function_declaration name: (method_index_expression) @name parameters: (_) @sig_end) @func
((function_call name: (identifier) @loader) @imp (#eq? @loader "require"))
`,

  scala: `
(function_definition name: (_) @name (parameters)* @overload_parameters body: (_) @signature_body) @func @native_signature
(function_declaration name: (_) @name (parameters)* @overload_parameters) @method @native_signature @method_requirement
(class_definition name: (identifier) @name body: (_)? @signature_body) @cls @native_signature
(object_definition name: (identifier) @name body: (_)? @signature_body) @cls @native_signature @scala_object
(package_object name: (identifier) @name body: (_)? @signature_body) @cls @native_signature @scala_object
(trait_definition name: (identifier) @name body: (_)? @signature_body) @trait_def @native_signature
(enum_definition name: (identifier) @name body: (_)? @signature_body) @enm @native_signature
(instance_expression (template_body) @signature_body) @anonymous_class @native_signature
(compilation_unit (val_definition pattern: (identifier) @name value: (lambda_expression parameters: (_) . (_) @signature_body)) @const_func @native_signature)
(template_body (val_definition pattern: (identifier) @name value: (lambda_expression parameters: (_) . (_) @signature_body)) @const_func @native_signature)
(type_definition name: (type_identifier) @name) @tdef
(given_definition name: (identifier) @name body: (_)? @signature_body) @impl_def @native_signature
(given_definition !name return_type: (_) @name body: (_)? @signature_body) @impl_def @native_signature @unnamed_given
(extension_definition parameters: (parameters . (parameter type: (_) @name)) parameters: (parameters)? . body: (_) @signature_body) @impl_def @native_signature @extension
(import_declaration) @imp
`,

  bash: `
(function_definition name: (word) @name body: (_) @signature_body) @func @native_signature
((command name: (command_name) @loader) @imp (#any-of? @loader "source" "."))
`,

  haskell: `
[(comment) (haddock)] @doc_block
(class_declarations (signature name: [(variable) (prefix_id)] @name) @haskell_signature)
(class_declarations (signature names: (binding_list [(variable) (prefix_id)] @name)) @haskell_signature)
(class_declarations (function) @haskell_default)
(declarations (signature name: [(variable) (prefix_id)] @haskell_typed_name) @haskell_type)
(function name: [(variable) (prefix_id)] @name) @func
(function (infix operator: (operator) @name)) @func
(declarations (bind name: [(variable) (prefix_id)] @name) @func)
(type_synomym name: (name) @name) @tdef
(newtype name: (name) @name) @tdef
(data_type name: (name) @name) @tdef
(type_family name: (name) @name) @tdef
(data_family name: (name) @name) @tdef
(foreign_import signature: (signature name: [(variable) (prefix_id)] @name)) @func @native_signature
(class name: (name) @name) @cls
(instance name: (_) @name patterns: (_)? @instance_types declarations: (_)? @signature_body) @impl_def @native_signature
(instance (infix) @name declarations: (_)? @signature_body) @impl_def @native_signature
(instance_declarations (bind name: [(variable) (prefix_id)] @name) @func)
(pattern_synonym (equation synonym: [(constructor) (apply) (record)] @name)) @func @applied_pattern
(pattern_synonym (equation synonym: (infix operator: (_) @name))) @func
(import) @imp
`,

  zig: `
(function_declaration name: (identifier) @name body: (_)? @signature_body) @func @native_signature
(variable_declaration (identifier) @name [(struct_declaration) (enum_declaration) (union_declaration) (opaque_declaration)]) @cls
(variable_declaration (identifier) @name (error_set_declaration)) @enm
(test_declaration (string) @name (block) @signature_body) @func @native_signature
(test_declaration (identifier) @name (block) @signature_body) @doctest @native_signature
(test_declaration . (block) @signature_body) @func @native_signature
((builtin_function (builtin_identifier) @loader) @imp (#eq? @loader "@import"))
`,

  css: `
(rule_set (selectors) @name) @func
(scope_statement (block) @signature_body) @cls @native_signature @css_group
(media_statement (block) @signature_body) @cls @native_signature @css_group
(supports_statement (block) @signature_body) @cls @native_signature @css_group
(at_rule (block) @signature_body) @cls @native_signature @css_group
(keyframes_statement (keyframes_name) @name) @cls
(import_statement) @imp
`,

  scss: `
(rule_set (selectors) @name (block) @signature_body) @func @native_signature
(media_statement (block) @signature_body) @cls @native_signature @css_group
(supports_statement (block) @signature_body) @cls @native_signature @css_group
(at_rule (block) @signature_body) @cls @native_signature @css_group
(keyframes_statement (keyframes_name) @name) @cls
(import_statement) @imp
[(use_statement) (forward_statement)] @imp
(mixin_statement name: (identifier) @name (block) @signature_body) @mixin_def @native_signature
(function_statement name: (identifier) @name (block) @signature_body) @func @native_signature
(include_statement) @imp
`,

  toml: `
(table (bare_key) @name "]" @sig_end) @cls
(table (dotted_key) @name "]" @sig_end) @cls
(table (quoted_key) @name "]" @sig_end) @cls
(table_array_element (bare_key) @name "]]" @sig_end) @cls
(table_array_element (dotted_key) @name "]]" @sig_end) @cls
(table_array_element (quoted_key) @name "]]" @sig_end) @cls
`,

  yaml: `
(block_mapping_pair key: (flow_node) @name) @func
`,

  sql: `
(create_table (object_reference) @name) @cls
(create_function (object_reference) @name) @func
(create_procedure (object_reference) @name) @func
(create_view (object_reference) @name) @cls
(create_materialized_view (object_reference) @name) @cls
(create_type (keyword_type) . (object_reference) @name) @tdef
(create_trigger (keyword_trigger) . (object_reference) @name) @func
`,

  pascal: `
[(brace_comment) (block_comment)] @doc_block
(type_declaration name: (identifier) @name (class_definition)) @cls
(type_declaration name: (identifier) @name (helper_definition)) @cls
(type_declaration name: (identifier) @name (record_definition)) @struct_def
(type_declaration name: (identifier) @name (interface_definition)) @iface
(type_declaration name: (identifier) @name (type_alias_definition (enum_type))) @enm
(function_definition header: (function_declaration name: (function_name) @name)) @func
(function_declaration name: (function_name) @name) @method
(class_property name: (identifier) @name) @property
(unit_reference name: (identifier) @imp)
`,

  markdown: `
[(block_quote [(section) (setext_heading)])
 (list_item [(section) (setext_heading)])] @heading_block
(atx_heading [(atx_h1_marker) (atx_h2_marker) (atx_h3_marker) (atx_h4_marker) (atx_h5_marker) (atx_h6_marker)] @atx_marker heading_content: (inline) @name) @heading
(setext_heading heading_content: (paragraph (inline) @name) [(setext_h1_underline) @setext_h1 (setext_h2_underline) @setext_h2]) @heading
(fenced_code_block (info_string (language) @name)) @code_block
(fenced_code_block) @code_block
(minus_metadata) @frontmatter
(link_reference_definition (link_label) @name) @ref
`,

  generic: `
(function_declaration name: (identifier) @name) @func
(function_definition name: (identifier) @name) @func
(class_declaration name: (identifier) @name) @cls
(class_definition name: (identifier) @name) @cls
(import_statement) @imp
(import_declaration) @imp
`,
};

// TSX parses angle brackets as JSX, so its grammar has no type_assertion node.
QUERIES.typescript = QUERIES.jsts + `
(type_assertion (expression) @wrapped_initializer) @initializer_wrapper
${functionInitializerBindings('(type_assertion)')}
`;

// Comments between parameters, by query key. A signature is shown on one line, where
// a line comment would hide the parameters after it.
for (const [queryKey, parameterList] of Object.entries({
  jsts: "formal_parameters", typescript: "formal_parameters", js: "formal_parameters",
  python: "parameters", go: "parameter_list", rust: "parameters", java: "formal_parameters",
  c: "parameter_list", cpp: "parameter_list", php: "formal_parameters", scala: "parameters",
  kotlin: "function_value_parameters", ruby: "method_parameters", lua: "parameters",
  zig: "parameters", swift: "function_declaration",
})) {
  const comment = ["rust", "java", "kotlin"].includes(queryKey) ? "line_comment" : "comment";
  QUERIES[queryKey] += `(${parameterList} (${comment}) @parameter_comment)\n`;
}
QUERIES.kotlin += "(primary_constructor (line_comment) @parameter_comment)\n";
QUERIES.swift += "(init_declaration (comment) @parameter_comment)\n";

function getQueryKey(language: string): string {
  switch (language) {
    case "javascript":
      return "js";
    case "typescript":
      return "typescript";
    case "tsx":
      return "jsts";
    case "python": return "python";
    case "go": return "go";
    case "rust": return "rust";
    case "ruby": return "ruby";
    case "java": return "java";
    case "c": return "c";
    case "cpp": return "cpp";
    case "kotlin": return "kotlin";
    case "swift": return "swift";
    case "php": return "php";
    case "lua": return "lua";
    case "scala": return "scala";
    case "bash": return "bash";
    case "haskell": return "haskell";
    case "zig": return "zig";
    case "css": return "css";
    case "scss": return "scss";
    case "toml": return "toml";
    case "yaml": return "yaml";
    case "sql": return "sql";
    case "markdown": return "markdown";
    case "pascal": return "pascal";
    default: return "generic";
  }
}

let queryTmpDir: string | null = null;
const queryFileCache = new Map<string, string>();

function getQueryFile(queryKey: string): string {
  if (queryFileCache.has(queryKey)) return queryFileCache.get(queryKey)!;

  if (!queryTmpDir) {
    queryTmpDir = mkdtempSync(join(tmpdir(), "smart-read-queries-"));
  }

  const filePath = join(queryTmpDir, `${queryKey}.scm`);
  writeFileSync(filePath, QUERIES[queryKey]);
  queryFileCache.set(queryKey, filePath);
  return filePath;
}

// `tree-sitter query -p <grammar-dir>` implies --rebuild (#3926): the CLI
// recompiles the grammar from source on EVERY invocation, so each smart_outline
// / smart_search / smart_unfold call paid a full C compile before it could match
// a single node. Building the grammar once and passing the artifact with
// `-l <lib> --lang-name <language>` turns the same call into a library load.
// Grammar libraries live in the data dir, not in node_modules: a plugin update
// replaces node_modules wholesale, and writing into a package directory that the
// installer owns is not ours to do.
const GRAMMAR_LIB_DIR = join(resolveDataDir(), "tree-sitter-libs");

// dlopen does not care about the suffix, but the platform-native one keeps the
// directory readable and matches what `tree-sitter build` emits elsewhere.
const GRAMMAR_LIB_EXTENSION = process.platform === "win32"
  ? ".dll"
  : process.platform === "darwin" ? ".dylib" : ".so";

// A grammar is `src/parser.c` plus an optional external scanner. Both are
// generated artifacts shipped in the npm package, so their mtimes are the
// cheapest available proxy for "this grammar changed".
const GRAMMAR_SOURCE_FILES = ["parser.c", "scanner.c", "scanner.cc"];

// Languages whose artifact could not be built or would not bind. Falling back to
// `-p` per call is correct but slow, so the decision is remembered rather than
// re-derived for every file batch.
const grammarLibOptOut = new Set<string>();

/** @internal — test-only: clear the build opt-out set so a prior failure does
 *  not permanently poison subsequent test cases running in the same process. */
export function _resetGrammarLibOptOut(): void {
  grammarLibOptOut.clear();
}

/** @internal — test-only: whether `language` fell back to `--grammar-path`. */
export function _isGrammarLibOptedOut(language: string): boolean {
  return grammarLibOptOut.has(language);
}

function newestGrammarSourceMtime(grammarPath: string): number {
  let newest = 0;
  for (const file of GRAMMAR_SOURCE_FILES) {
    try {
      const stats = statSync(join(grammarPath, "src", file));
      if (stats.mtimeMs > newest) newest = stats.mtimeMs;
    } catch {
      // [ANTI-PATTERN IGNORED]: an absent scanner is the normal case for most
      // grammars; only parser.c is guaranteed to exist.
    }
  }
  return newest;
}

/**
 * The compiled grammar a package ships for Windows, or null when it ships none
 * (Kotlin, SQL, Pascal).
 *
 * The CLI compiles grammars there with Visual Studio's compiler, which most
 * machines don't have, so every smart tool call came back empty (#1247). The
 * package's `.node` file is an ordinary DLL: it exports `tree_sitter_<name>` and
 * only delay-loads node.exe, so the CLI opens it like a library it built itself.
 */
function shippedWindowsGrammarLib(language: string, grammarPath: string): string | null {
  if (process.platform !== "win32") return null;
  const packageName = GRAMMAR_PACKAGES[language].match(/^(?:@[^/]+\/)?[^/]+/)![0];
  // prebuildify writes the slash of a scoped package name as `+`.
  const fileName = `${packageName.replace("/", "+")}.node`;
  // TypeScript, PHP and Markdown keep each grammar in a folder of the package.
  return [grammarPath, dirname(grammarPath)]
    .map(dir => join(dir, "prebuilds", `win32-${process.arch}`, fileName))
    .find(libPath => existsSync(libPath)) ?? null;
}

/**
 * The library to query `language` with: the one its package ships on Windows,
 * otherwise `grammarPath` compiled once. Null when the caller should stay on the
 * `--grammar-path` path.
 *
 * A compiled library older than the grammar sources is rebuilt: a plugin update
 * ships new grammar packages, and silently querying with the previous grammar
 * would return wrong symbols instead of an error.
 */
function ensureGrammarLib(language: string, grammarPath: string): string | null {
  // Ahead of the opt-out: with no compiler to fall back on, one query that timed
  // out would leave the language without symbols until the process restarts.
  const shippedLibPath = shippedWindowsGrammarLib(language, grammarPath);
  if (shippedLibPath) return shippedLibPath;

  if (grammarLibOptOut.has(language)) return null;

  const libPath = join(GRAMMAR_LIB_DIR, `${language}${GRAMMAR_LIB_EXTENSION}`);

  try {
    // Deliberately re-stated per call instead of memoized: four stats cost
    // nothing next to the process spawn they guard, and a memo would pin a
    // long-lived MCP server to the grammar that was current at boot.
    const needsBuild = !existsSync(libPath)
      || statSync(libPath).mtimeMs < newestGrammarSourceMtime(grammarPath);

    if (needsBuild) {
      mkdirSync(GRAMMAR_LIB_DIR, { recursive: true });
      execFileSync(resolveTreeSitterBinPath(), ["build", "-o", libPath, grammarPath], {
        encoding: "utf-8",
        timeout: 120000,
        stdio: ["pipe", "pipe", "pipe"],
      });
    }

    return libPath;
  } catch (error) {
    logger.debug('WORKER', `tree-sitter build failed for ${language}; falling back to --grammar-path`, undefined, error instanceof Error ? error : undefined);
    grammarLibOptOut.add(language);
    return null;
  }
}

interface RawCapture {
  tag: string;
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
  text?: string;
}

interface RawMatch {
  pattern: number;
  captures: RawCapture[];
}

function runQuery(queryFile: string, sourceFile: string, grammarPath: string, language: string): RawMatch[] {
  const result = runBatchQuery(queryFile, [sourceFile], grammarPath, language);
  return result.get(sourceFile) || [];
}

// `.h` names a C and a C++ header alike. Read it as C++ when a line outside comments
// opens with something C does not have; the C grammar loses the classes otherwise.
const CPP_HEADER_LINE = /^[ \t]*(?:(?:enum[ \t]+)?class[ \t]+\w|(?:inline[ \t]+)?namespace\b|template[ \t]*<|virtual[ \t]|using[ \t]+\w|(?:public|private|protected)[ \t]*:)/m;

function detectSourceLanguage(filePath: string, content: string): string {
  const language = detectLanguage(filePath);
  return language === "c" && /\.h$/i.test(filePath)
    && CPP_HEADER_LINE.test(content.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "")) ? "cpp" : language;
}

function execQuery(execArgs: string[], sourceFiles: string[]): string | null {
  // Native capture output can exceed execFileSync's fixed pipe buffer for a
  // language batch. Spool stdout to an owned file so valid matches survive.
  const outputDir = mkdtempSync(join(tmpdir(), "smart-read-query-output-"));
  const outputPath = join(outputDir, "captures.txt");
  let outputFd: number | undefined;
  try {
    // A byte-bounded source batch can still contain thousands of tiny files.
    // Keep their owned snapshot paths out of argv (notably limited on Windows).
    const pathsFile = join(outputDir, "paths.txt");
    writeFileSync(pathsFile, sourceFiles.join("\n") + "\n");
    outputFd = openSync(outputPath, "w");
    execFileSync(resolveTreeSitterBinPath(), [...execArgs, "--paths", pathsFile], { encoding: "utf-8", timeout: 30000, stdio: ["pipe", outputFd, "pipe"] });
    return readFileSync(outputPath, "utf-8");
  } catch (error) {
    logger.debug('WORKER', `tree-sitter query failed for ${sourceFiles.length} file(s)`, undefined, error instanceof Error ? error : undefined);
    return null;
  } finally {
    if (outputFd !== undefined) closeSync(outputFd);
    rmSync(outputDir, { recursive: true, force: true });
  }
}

function runBatchQuery(queryFile: string, sourceFiles: string[], grammarPath: string, language: string): Map<string, RawMatch[]> {
  if (sourceFiles.length === 0) return new Map();

  const libPath = ensureGrammarLib(language, grammarPath);
  if (libPath) {
    const langName = GRAMMAR_LANG_NAME[language] ?? language;
    const output = execQuery(["query", "-l", libPath, "--lang-name", langName, queryFile], sourceFiles);
    if (output !== null) return parseMultiFileQueryOutput(output);

    // The artifact exists but will not bind — a grammar whose language function
    // is not named after our language key would fail here on every call. Drop
    // back to --grammar-path permanently rather than paying two spawns per batch.
    grammarLibOptOut.add(language);
  }

  const output = execQuery(["query", "-p", grammarPath, queryFile], sourceFiles);
  return output === null ? new Map() : parseMultiFileQueryOutput(output);
}

function parseMultiFileQueryOutput(output: string): Map<string, RawMatch[]> {
  const fileMatches = new Map<string, RawMatch[]>();
  let currentFile: string | null = null;
  let currentMatch: RawMatch | null = null;

  for (const line of output.split("\n")) {
    if (line.length > 0 && !line.startsWith(" ") && !line.startsWith("\t")) {
      currentFile = line.trim();
      if (!fileMatches.has(currentFile)) {
        fileMatches.set(currentFile, []);
      }
      currentMatch = null;
      continue;
    }

    if (!currentFile) continue;

    const patternMatch = line.match(/^\s+pattern:\s+(\d+)/);
    if (patternMatch) {
      currentMatch = { pattern: parseInt(patternMatch[1]), captures: [] };
      fileMatches.get(currentFile)!.push(currentMatch);
      continue;
    }

    const captureMatch = line.match(
      /^\s+capture:\s+(?:\d+\s*-\s*)?(\w+),\s*start:\s*\((\d+),\s*(\d+)\),\s*end:\s*\((\d+),\s*(\d+)\)(?:,\s*text:\s*`([^`]*)`)?/
    );
    if (captureMatch && currentMatch) {
      currentMatch.captures.push({
        tag: captureMatch[1],
        startRow: parseInt(captureMatch[2]),
        startCol: parseInt(captureMatch[3]),
        endRow: parseInt(captureMatch[4]),
        endCol: parseInt(captureMatch[5]),
        text: captureMatch[6],
      });
    }
  }

  return fileMatches;
}

const KIND_MAP: Record<string, CodeSymbol["kind"]> = {
  func: "function",
  ts_signature: "function",
  c_declaration: "function",
  rust_signature: "function",
  const_func: "function",
  cls: "class",
  anonymous_class: "class",
  method: "method",
  ctor: "method",
  kotlin_ctor: "method",
  swift_init: "method",
  haskell_signature: "method",
  iface: "interface",
  tdef: "type",
  enm: "enum",
  struct_def: "struct",
  trait_def: "trait",
  const_def: "const",
  macro_def: "macro",
  variant: "variant",
  impl_def: "impl",
  namespace_def: "namespace",
  mixin_def: "mixin",
  property: "property",
  heading: "section",
  code_block: "code",
  frontmatter: "metadata",
  ref: "reference",
  doctest: "function",
};

const CONTAINER_KINDS = new Set(["class", "struct", "impl", "trait", "interface", "namespace"]);

// Languages whose query marks the end of a signature with @sig_end captures.
const SIGNATURE_END_LANGUAGES = new Set(["python", "ruby", "lua", "toml"]);

// Kinds that own nested symbols only in some languages: a PHP enum holds its
// methods, and a Haskell function holds its `where`/`let` helpers.
const LANGUAGE_CONTAINER_KINDS: Partial<Record<string, ReadonlySet<CodeSymbol["kind"]>>> = {
  java: new Set(["enum"]),
  php: new Set(["enum"]),
  rust: new Set(["enum"]),
  scala: new Set(["enum"]),
  haskell: new Set(["function"]),
  go: new Set(["type"]),
};

// Outline limits count UTF-16 code units. Leave a split character out of the preview.
function outlinePrefix(text: string, length: number): string {
  return text.slice(0, length).replace(/[\uD800-\uDBFF]$/, "");
}

function extractSignatureFromLines(lines: string[], startRow: number, endRow: number, startCol: number): string {
  const firstLine = Buffer.from(lines[startRow] || "").subarray(startCol).toString();
  let sig = firstLine;

  if (!sig.trimEnd().endsWith("{") && !sig.trimEnd().endsWith(":")) {
    const chunk = [firstLine, ...lines.slice(startRow + 1, Math.min(startRow + 10, endRow + 1))].join("\n");
    const braceIdx = chunk.indexOf("{");
    if (braceIdx !== -1 && braceIdx < 500) {
      sig = chunk.slice(0, braceIdx).replace(/\n/g, " ").replace(/\s+/g, " ").trim();
    }
  }

  return sig.replace(/\s*[{:]\s*$/, "").trim();
}

// `#` opens a line comment only in these languages. Elsewhere a `#` line is
// code: a C or C++ preprocessor directive, a Rust attribute, a JavaScript
// private field or a shebang.
const HASH_COMMENT_LANGUAGES = new Set(["python", "ruby", "bash", "php", "toml", "yaml"]);

function isHashComment(trimmed: string, row: number, language: string): boolean {
  return HASH_COMMENT_LANGUAGES.has(language) && trimmed.startsWith("#") && !(row === 0 && trimmed.startsWith("#!"));
}

const DASH_COMMENT_LANGUAGES = new Set(["lua", "sql", "haskell"]);

function isDashComment(trimmed: string, language: string): boolean {
  return DASH_COMMENT_LANGUAGES.has(language) && trimmed.startsWith("--");
}

// A `/* … */` that opens and closes on one line, with no code after it.
function isOneLineBlockComment(trimmed: string): boolean {
  return trimmed.startsWith("/*") && trimmed.indexOf("*/", 2) === trimmed.length - 2;
}

// The last line of a block comment (` */`, ` * text */`). A scan enters the block
// there, so any other line that starts with `*` is code: a CSS `* { … }` rule.
function isBlockCommentEnd(trimmed: string): boolean {
  return trimmed.startsWith("*") && trimmed.endsWith("*/");
}

// Languages whose decorators sit above the captured declaration. Java, Swift
// and Scala annotations belong to the declaration itself; a Ruby `@` line is
// an instance or class variable expression and a CSS one is an at-rule.
const DECORATOR_LANGUAGES = new Set(["python", "javascript", "typescript", "tsx"]);

/** Rows above a declaration that only the syntax tree can read, by their last row. */
type DocRows = Map<number, { startRow: number; isComment: boolean; isDeclaration?: boolean }>;

/**
 * Decorators, attributes and `template <…>` headers that a doc comment sits
 * above, and block comments not written as `/* … *\/`. One that shares a row with
 * code belongs to that code.
 */
function indexDocRows(matches: RawMatch[], lines: string[], language: string): DocRows {
  const rows: DocRows = new Map();
  for (const { captures } of matches) {
    const end = captures.find(c => c.tag === "doc_prefix" || c.tag === "doc_block");
    if (!end) continue;
    const start = captures.find(c => c.tag === "doc_prefix_start") ?? end;
    const isComment = end.tag === "doc_block";
    // `@Input() name = "";` is a declaration of its own, not a decorator of the next
    // one. What can follow a decorator on its row is a comment or another decorator.
    if (["javascript", "typescript", "tsx"].includes(language)
      && !/^(?:\s|\/\*.*?\*\/)*(?:$|@|\/\/|\/\*(?!.*\*\/))/.test(Buffer.from(lines[end.endRow]).subarray(end.endCol).toString())) {
      rows.set(end.endRow, { startRow: start.startRow, isComment, isDeclaration: true });
      continue;
    }
    // Line scans already read a one-line decorator, attribute, `#` or `--`, but not
    // a Sorbet `sig { … }` above a Ruby method.
    if (start.startRow === end.endRow && language !== "cpp" && language !== "haskell" && language !== "pascal"
      && !(language === "ruby" && !isComment)) continue;
    if (Buffer.from(lines[start.startRow]).subarray(0, start.startCol).toString().trim()
      || Buffer.from(lines[end.endRow]).subarray(end.endCol).toString().trim()) continue;
    // `{$IFDEF X}` is a Pascal compiler directive.
    if (language === "pascal" && /^\s*(?:\{|\(\*)\$/.test(lines[start.startRow])) continue;
    rows.set(end.endRow, { startRow: start.startRow, isComment });
  }
  return rows;
}

function findCommentAbove(lines: string[], startRow: number, language: string, docRows: DocRows): string | undefined {
  const commentLines: string[] = [];
  let foundComment = false;
  // Every line inside a /* ... */ block is comment text, whatever it starts
  // with. Scanning upward, a block is entered at its closing `*/` and left at
  // its opening `/*`. A `//` or `#` line that happens to end in `*/`
  // (`// Matches /a*/`) closes nothing.
  let inBlockComment = false;

  for (let i = startRow - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (inBlockComment) {
      commentLines.unshift(lines[i]);
      if (trimmed.startsWith("/*")) inBlockComment = false;
      continue;
    }
    const block = docRows.get(i);
    if (block?.isDeclaration) break;
    if (block) {
      if (block.isComment) {
        commentLines.unshift(...lines.slice(block.startRow, i + 1));
        foundComment = true;
      }
      i = block.startRow;
      continue;
    }
    if (trimmed === "") {
      if (foundComment) break;
      continue;
    }
    // A Rust outer attribute is not documentation; a doc comment, if there is
    // one, is above it.
    if (language === "rust" && trimmed.startsWith("#[")) {
      continue;
    }
    if (trimmed.startsWith("/**") || isBlockCommentEnd(trimmed) ||
        trimmed.startsWith("//") || trimmed.startsWith("///") || trimmed.startsWith("//!") ||
        isHashComment(trimmed, i, language) || isDashComment(trimmed, language) || isOneLineBlockComment(trimmed) ||
        (DECORATOR_LANGUAGES.has(language) && trimmed.startsWith("@"))) {
      commentLines.unshift(lines[i]);
      foundComment = true;
      if (trimmed.endsWith("*/") && !trimmed.startsWith("/*") &&
          !trimmed.startsWith("//") && !trimmed.startsWith("#") && !isDashComment(trimmed, language)) inBlockComment = true;
    } else {
      break;
    }
  }

  return commentLines.length > 0 ? commentLines.join("\n").trim() : undefined;
}

// The first string statement is a docstring even when it shares the `def` or
// `class` row. Native ranges also exclude statements following its semicolon.
function pythonDocstringText(lines: string[], captures: RawCapture[]): string | undefined {
  let text = "";
  for (const capture of captures) {
    const literal = captureLines(lines, capture).join("\n");
    const opening = /^[rRuU]?("""|'''|"|')/.exec(literal);
    // Bytes and interpolated strings are expressions, not Python docstrings.
    if (!opening) return undefined;
    text += literal.slice(opening[0].length, -opening[1].length);
  }
  return text.trim() || undefined;
}

function isExported(
  name: string, range: RawCapture,
  hasContainingExport: (range: RawCapture) => boolean,
  lines: string[], language: string
): boolean {
  switch (language) {
    case "javascript":
    case "typescript":
    case "tsx":
      return hasContainingExport(range);
    case "python":
      return !name.startsWith("_");
    case "go":
      return name.length > 0 && name[0] === name[0].toUpperCase() && name[0] !== name[0].toLowerCase();
    case "rust":
      return lines[range.startRow]?.trimStart().startsWith("pub") ?? false;
    default:
      return true;
  }
}

// Tree-sitter columns are UTF-8 byte offsets, not JS string indices, and the
// CLI prints no `text` for a capture that spans rows. Cutting the last row at
// its end column before the first row at its start column keeps a one-row
// capture free of offset arithmetic.
function captureLines(lines: string[], capture: RawCapture): string[] {
  const captured = lines.slice(capture.startRow, capture.endRow + 1);
  if (captured.length === 0) return [];
  const last = captured.length - 1;
  captured[last] = Buffer.from(captured[last] ?? "").subarray(0, capture.endCol).toString();
  captured[0] = Buffer.from(captured[0] ?? "").subarray(capture.startCol).toString();
  return captured;
}

// A capture as one line: each row loses its indentation and CRLF, while
// whitespace inside a row stays exact, so `"a  b"` and `"a b"` stay distinct.
function captureText(lines: string[], capture: RawCapture): string {
  return captureLines(lines, capture).map(line => line.trim()).filter(Boolean).join(" ");
}

// Tree-sitter ranges include columns: row-only comparisons lose methods
// on the opening line and cannot distinguish adjacent one-line declarations.
function rangeContains(outer: RawCapture, inner: RawCapture): boolean {
  return (inner.startRow > outer.startRow
      || (inner.startRow === outer.startRow && inner.startCol >= outer.startCol))
    && (inner.endRow < outer.endRow
      || (inner.endRow === outer.endRow && inner.endCol <= outer.endCol));
}

type SymbolContainer = { sym: CodeSymbol; range: RawCapture };

type IndexedExportRange = { range: RawCapture; order: number };

/** Index export ranges by ascending start with a segment tree of latest end,
 * avoiding O(symbols * exports) rescans while preserving original capture order
 * when nested export statements enclose the same declaration. */
function indexExportRanges(exportRanges: RawCapture[]): {
  hasContaining: (range: RawCapture) => boolean;
  containing: (range: RawCapture) => RawCapture[];
} {
  if (exportRanges.length === 0) {
    return { hasContaining: () => false, containing: () => [] };
  }
  const sorted: IndexedExportRange[] = exportRanges
    .map((range, order) => ({ range, order }))
    .sort((a, b) => a.range.startRow - b.range.startRow
      || a.range.startCol - b.range.startCol
      || a.order - b.order);

  let size = 1;
  while (size < sorted.length) size *= 2;
  const latestEnd = new Array<RawCapture | undefined>(size * 2);
  const endsBefore = (left: RawCapture, right: RawCapture) => left.endRow < right.endRow
    || (left.endRow === right.endRow && left.endCol < right.endCol);
  for (let index = 0; index < sorted.length; index++) latestEnd[size + index] = sorted[index].range;
  for (let index = size - 1; index > 0; index--) {
    const left = latestEnd[index * 2];
    const right = latestEnd[index * 2 + 1];
    latestEnd[index] = !left ? right : !right || endsBefore(right, left) ? left : right;
  }

  // First entry whose start is strictly after `range`'s start.
  const upperBound = (range: RawCapture): number => {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const middle = low + ((high - low) >> 1);
      const start = sorted[middle].range;
      if (start.startRow < range.startRow
        || (start.startRow === range.startRow && start.startCol <= range.startCol)) low = middle + 1;
      else high = middle;
    }
    return low;
  };

  const hasContaining = (range: RawCapture): boolean => {
    const limit = upperBound(range);
    if (limit === 0) return false;
    const visit = (node: number, begin: number, end: number): boolean => {
      const latest = latestEnd[node];
      if (begin >= limit || !latest || endsBefore(latest, range)) return false;
      if (end - begin === 1) return true;
      const middle = begin + ((end - begin) >> 1);
      return visit(node * 2, begin, middle) || visit(node * 2 + 1, middle, end);
    };
    return visit(1, 0, size);
  };

  const containing = (range: RawCapture): RawCapture[] => {
    const limit = upperBound(range);
    if (limit === 0) return [];
    const found: IndexedExportRange[] = [];
    const visit = (node: number, begin: number, end: number): void => {
      const latest = latestEnd[node];
      if (begin >= limit || !latest || endsBefore(latest, range)) return;
      if (end - begin === 1) {
        found.push(sorted[begin]);
        return;
      }
      const middle = begin + ((end - begin) >> 1);
      visit(node * 2, begin, middle);
      visit(node * 2 + 1, middle, end);
    };
    visit(1, 0, size);
    if (found.length > 1) found.sort((a, b) => a.order - b.order);
    return found.map(entry => entry.range);
  };

  return { hasContaining, containing };
}

/** Search containers in their existing priority order without rescanning every
 * sibling for each symbol. Starts are descending; each tree node records the
 * latest end in its interval, so intervals that cannot enclose a range are
 * skipped together. Equal starts keep the existing stable capture order. */
function indexContainers(containers: SymbolContainer[]): (range: RawCapture, exclude?: CodeSymbol) => SymbolContainer | undefined {
  let size = 1;
  while (size < containers.length) size *= 2;
  const latestEnd = new Array<RawCapture | undefined>(size * 2);
  const endsBefore = (left: RawCapture, right: RawCapture) => left.endRow < right.endRow
    || (left.endRow === right.endRow && left.endCol < right.endCol);
  for (let index = 0; index < containers.length; index++) latestEnd[size + index] = containers[index].range;
  for (let index = size - 1; index > 0; index--) {
    const left = latestEnd[index * 2];
    const right = latestEnd[index * 2 + 1];
    latestEnd[index] = !left ? right : !right || endsBefore(right, left) ? left : right;
  }

  return (range, exclude) => {
    // A container starting after the symbol cannot own it. Restrict the tree
    // search to the suffix whose starts are at or before the symbol's start.
    let low = 0;
    let high = containers.length;
    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      const start = containers[middle].range;
      if (start.startRow > range.startRow || (start.startRow === range.startRow && start.startCol > range.startCol)) low = middle + 1;
      else high = middle;
    }
    const first = low;
    const find = (node: number, begin: number, end: number): SymbolContainer | undefined => {
      const latest = latestEnd[node];
      if (end <= first || !latest || endsBefore(latest, range)) return undefined;
      if (end - begin === 1) {
        const container = containers[begin];
        return container.sym !== exclude ? container : undefined;
      }
      const middle = begin + Math.floor((end - begin) / 2);
      return find(node * 2, begin, middle) ?? find(node * 2 + 1, middle, end);
    };
    return find(1, 0, size);
  };
}

/** The source with each line comment between parameters blanked, so columns stay valid. */
function withoutParameterComments(matches: RawMatch[], lines: string[]): string[] {
  const blanked = [...lines];
  for (const { captures } of matches) for (const capture of captures) {
    if (capture.tag !== "parameter_comment") continue;
    const row = Buffer.from(blanked[capture.startRow] ?? "");
    if (!/^(?:\/\/|#|--(?!\[=*\[))/.test(row.subarray(capture.startCol).toString())) continue;
    blanked[capture.startRow] = row.subarray(0, capture.startCol).toString();
  }
  return blanked;
}

/**
 * A Scala 3 body without braces runs to the start of the next declaration. Leave out the
 * blank lines and the comment of that declaration: it is not indented below this one.
 */
function trimScalaBody(range: RawCapture, lines: string[]): RawCapture {
  if (lines[range.endRow]?.slice(0, range.endCol).trim()) return range;
  const indent = (row: number): number => lines[row].search(/\S/);
  let endRow = range.endRow - 1;
  while (endRow > range.startRow) {
    const trimmed = lines[endRow].trim();
    let commentStart = endRow;
    if (trimmed.endsWith("*/")) while (commentStart > range.startRow && !lines[commentStart].trim().startsWith("/*")) commentStart--;
    const isComment = trimmed.startsWith("//") || (trimmed.endsWith("*/") && commentStart > range.startRow);
    if (trimmed && !(isComment && indent(commentStart) <= indent(range.startRow))) break;
    endRow = commentStart - 1;
  }
  return endRow < range.startRow ? range : { ...range, endRow, endCol: Buffer.byteLength(lines[endRow].trimEnd()) };
}

function buildSymbols(matches: RawMatch[], lines: string[], language: string): { symbols: CodeSymbol[]; imports: string[]; ranges: Map<CodeSymbol, RawCapture>; docRows: DocRows } {
  lines = withoutParameterComments(matches, lines);
  const docRows = indexDocRows(matches, lines, language);
  const symbols: CodeSymbol[] = [];
  const captureKey = (capture: RawCapture) => `${capture.startRow}:${capture.startCol}:${capture.endRow}:${capture.endCol}`;
  // A signature without a body is a declaration of its own in an ambient module,
  // class or `.d.ts` file. Beside a same-scope implementation of its name it is an overload.
  const mayOverload = matches.some(({ captures }) => captures.some(c => c.tag === "ts_overload"));
  const implemented = new Set<string>();
  if (mayOverload) {
    const scopeMap = new Map<string, RawCapture>();
    for (const { captures } of matches) for (const cap of captures) {
      if (cap.tag === "ts_overload" || cap.tag === "signature_body" || cap.tag === "initializer_body" || cap.tag === "namespace_def") scopeMap.set(captureKey(cap), cap);
    }
    const enclosingScope = (node: RawCapture) => {
      const nodeKey = captureKey(node);
      let best: RawCapture | undefined;
      for (const scope of scopeMap.values()) {
        if (rangeContains(scope, node) && captureKey(scope) !== nodeKey && (!best || rangeContains(best, scope))) best = scope;
      }
      return best;
    };
    for (const { captures } of matches) {
      const name = captures.find(c => c.tag === "name");
      if (!name) continue;
      const methodScope = captures.find(c => c.tag === "ts_method_scope");
      const func = !methodScope && captures.find(c => c.tag === "func");
      const scope = methodScope
        ?? (func && captures.some(c => c.tag === "signature_body") && /^(?:async\s+)?function\b/.test(captureText(lines, func))
          ? enclosingScope(func) : undefined);
      if (scope) implemented.add(`${captureKey(scope)}:${captureText(lines, name)}`);
    }
  }
  const imports: string[] = [];
  const exportRanges: RawCapture[] = [];
  const singletonScopes: RawCapture[] = [];
  // A grouped Go `type ( … )` lists each member through its own capture, so
  // the whole-group match a member also produces is dropped.
  const goTypeGroups = new Set<string>();
  const decoratedRanges = new Map<string, RawCapture>();
  const unfoldWrappers = new Map<string, RawCapture>();
  const pythonDocstrings = new Map<string, RawCapture[]>();
  const pythonAccessors = new Map<string, string>();
  const signatureTerminators = new Map<string, RawCapture>();
  const swiftParameters = new Map<string, string[]>();
  const swiftHeaders = new Map<string, { generics?: string; constraints?: string }>();
  const haskellSignatures = new Set<CodeSymbol>();
  const callableNames = new Map<CodeSymbol, string>();
  const cppDefinitionNames = new Map<CodeSymbol, string>();
  const haskellDefaults: RawCapture[] = [];
  const ranges = new Map<CodeSymbol, RawCapture>();
  const scalaObjects = new Set<CodeSymbol>();
  const implementedTraits = new Map<CodeSymbol, string>();
  const aliasedTypes = new Map<CodeSymbol, RawCapture>();
  const containers: SymbolContainer[] = [];
  const swiftSignature = (key: string) => {
    const header = swiftHeaders.get(key);
    return `${header?.generics ?? ""}(${(swiftParameters.get(key) ?? []).join(", ")})${header?.constraints ? ` ${header.constraints}` : ""}`;
  };
  const initializerBodies = new Map<string, RawCapture>();
  const initializerWrappers = new Map<string, RawCapture>();

  for (const match of matches) {
    const pythonDefinition = match.captures.find(c => c.tag === "python_accessor_definition");
    if (pythonDefinition) {
      const factory = match.captures.find(c => c.tag === "python_property_factory");
      const accessor = match.captures.find(c => c.tag === "python_property_accessor");
      const decorator = accessor ? captureText(lines, accessor) : factory && captureText(lines, factory);
      const keyword = factory ? (decorator === "property" ? "get" : undefined)
        : decorator === "getter" ? "get" : decorator === "setter" ? "set" : decorator === "deleter" ? "delete" : undefined;
      if (keyword) pythonAccessors.set(`${pythonDefinition.startRow}:${pythonDefinition.startCol}`, keyword);
    }
    const initializerFunction = match.captures.find(c => c.tag === "initializer_function");
    const initializerBody = match.captures.find(c => c.tag === "initializer_body");
    if (initializerFunction && initializerBody) initializerBodies.set(captureKey(initializerFunction), initializerBody);
    const wrapper = match.captures.find(c => c.tag === "initializer_wrapper");
    const wrapped = match.captures.find(c => c.tag === "wrapped_initializer");
    if (wrapper && wrapped) initializerWrappers.set(captureKey(wrapper), wrapped);
    const docstringBody = match.captures.find(c => c.tag === "python_docstring_body");
    const docstring = match.captures.find(c => c.tag === "python_docstring");
    if (docstringBody && docstring) {
      const key = `${docstringBody.startRow}:${docstringBody.startCol}`;
      const parts = pythonDocstrings.get(key) ?? [];
      parts.push(docstring);
      pythonDocstrings.set(key, parts);
    }
    for (const cap of match.captures) {
      if (cap.tag === "unfold_outer" || cap.tag === "unfold_prefix") {
        const inner = match.captures.find(capture => capture.tag === "unfold_inner");
        if (inner) unfoldWrappers.set(`${inner.startRow}:${inner.startCol}`, cap.tag === "unfold_prefix"
          ? { ...inner, startRow: cap.startRow, startCol: cap.startCol } : cap);
      }
      if (cap.tag === "haskell_default") haskellDefaults.push(cap);
      if (cap.tag === "terminated_signature") {
        const terminator = match.captures.find(c => c.tag === "signature_terminator");
        if (terminator) signatureTerminators.set(`${cap.startRow}:${cap.startCol}`, terminator);
      }
      if (cap.tag === "exp") {
        exportRanges.push(cap);
      }
      if (cap.tag === "decorated_outer") {
        const inner = match.captures.find(capture => capture.tag === "decorated_inner");
        if (inner) decoratedRanges.set(`${inner.startRow}:${inner.startCol}`, cap);
      }
      if (cap.tag === "swift_header") {
        const key = `${cap.startRow}:${cap.startCol}`;
        const header = swiftHeaders.get(key) ?? {};
        for (const detail of match.captures) {
          if (detail.tag === "swift_generics") header.generics = captureLines(lines, detail).join(" ").replace(/\s+/g, " ").trim();
          if (detail.tag === "swift_constraints") header.constraints = captureLines(lines, detail).join(" ").replace(/\s+/g, " ").trim();
        }
        swiftHeaders.set(key, header);
      }
      if (cap.tag === "swift_parameters") {
        const parameter = match.captures.find(capture => capture.tag === "swift_parameter");
        if (parameter) {
          const key = `${cap.startRow}:${cap.startCol}`;
          const parameters = swiftParameters.get(key) ?? [];
          parameters.push(captureLines(lines, parameter).join(" ").replace(/\s+/g, " ").trim());
          swiftParameters.set(key, parameters);
        }
      }
      if (cap.tag === "singleton_scope") {
        singletonScopes.push(cap);
      }
      if (cap.tag === "go_type_group") {
        goTypeGroups.add(`${cap.startRow}:${cap.startCol}:${cap.endRow}:${cap.endCol}`);
      }
      if (cap.tag === "imp") {
        // Outlines go straight into an agent's context, so each entry is one
        // line capped at the 200-char signature budget: a Go `import ( … )`
        // group or an SCSS `@include { … }` is one capture that can span many
        // rows. Keep both ends, because an import's module source comes last.
        let importText = captureText(lines, cap);
        // Kotlin's grammar puts a comment that follows `import a.*` in the import.
        if (language === "kotlin") importText = importText.replace(/\s*\/[/*].*/s, "");
        imports.push(importText.length > 200
          ? `${outlinePrefix(importText, 140)} … ${importText.slice(-55).replace(/^[\uDC00-\uDFFF]/, "")}`
          : importText);
      }
    }
  }

  // Names are captured independently of the surrounding pointer/reference
  // wrappers. The first native function declarator inside a definition names
  // that function, before any callback parameters or nested definitions.
  // `LUA_API int (lua_gettop)(…)` and `int EXPORTED(area)(…)` parse as a function
  // that returns a function, which C does not have: the parameter is the name.
  const macroMatches = matches.filter(match => match.captures.some(c => c.tag === "macro_return_type"));
  const misreadNames = new Set(macroMatches.flatMap(match => match.captures.filter(c => c.tag === "macro_return_type").map(captureKey)));
  const macroNames = new Set(macroMatches.flatMap(match => match.captures.filter(c => c.tag === "function_name")));
  const functionNames = matches.flatMap(match => match.captures.filter(c => c.tag === "function_name" && !misreadNames.has(captureKey(c))))
    .sort((a, b) => a.startRow - b.startRow || a.startCol - b.startCol);
  const findFunctionName = (definition: RawCapture): RawCapture | undefined => {
    let low = 0;
    let high = functionNames.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const capture = functionNames[mid];
      if (capture.startRow < definition.startRow
        || (capture.startRow === definition.startRow && capture.startCol < definition.startCol)) low = mid + 1;
      else high = mid;
    }
    const capture = functionNames[low];
    return capture && (capture.endRow < definition.endRow
      || (capture.endRow === definition.endRow && capture.endCol <= definition.endCol)) ? capture : undefined;
  };
  // A declarator can contain callback signatures or an initializer's local
  // functions. Exclude those native scopes before associating header APIs.
  // Sweep sorted ranges once instead of rescanning every parameter list for
  // each declaration in a large header.
  const excludedScopes = matches.flatMap(match => match.captures.filter(c => c.tag === "c_nonfunction_scope"))
    .sort((a, b) => a.startRow - b.startRow || a.startCol - b.startCol);
  const declarationNames = new Set<RawCapture>();
  let scopeIndex = 0;
  let farthestScope: RawCapture | undefined;
  for (const name of functionNames) {
    while (scopeIndex < excludedScopes.length) {
      const scope = excludedScopes[scopeIndex];
      if (scope.startRow > name.startRow || (scope.startRow === name.startRow && scope.startCol > name.startCol)) break;
      if (!farthestScope || scope.endRow > farthestScope.endRow
        || (scope.endRow === farthestScope.endRow && scope.endCol > farthestScope.endCol)) farthestScope = scope;
      scopeIndex++;
    }
    if (!farthestScope || !rangeContains(farthestScope, name) || macroNames.has(name)) declarationNames.add(name);
  }
  const exportIndex = indexExportRanges(exportRanges);
  const namedDeclarators = new Map<RawCapture, RawCapture>();
  for (const match of matches) {
    const declarator = match.captures.find(c => c.tag === "c_named_function");
    const name = match.captures.find(c => c.tag === "function_name");
    if (declarator && name && declarationNames.has(name)) namedDeclarators.set(name, declarator);
  }
  // A class bound to a name (`const A = class {}`) is listed under it only.
  const namedClasses = new Set(matches.flatMap(match => match.captures.filter(c => c.tag === "named_class").map(captureKey)));
  const anonymousClasses = new Set<CodeSymbol>();
  // `local M = { open = function() end }` defines `M.open`, as `function M.open()` does.
  const luaTables = new Map<string, { name: string; owner?: RawCapture }>();
  for (const { captures } of matches) {
    const table = captures.find(c => c.tag === "lua_table");
    const tableName = captures.find(c => c.tag === "lua_table_name");
    if (table && tableName) luaTables.set(captureKey(table), { name: captureText(lines, tableName), owner: captures.find(c => c.tag === "lua_owner") });
  }
  const unwrapInitializer = (capture: RawCapture): RawCapture => {
    for (let wrapped = initializerWrappers.get(captureKey(capture)); wrapped; wrapped = initializerWrappers.get(captureKey(capture))) capture = wrapped;
    return capture;
  };
  const heldObjects = new Set<string>();
  const nestedObjects: string[] = [];
  // Holders first, then the objects one level inside them.
  for (const nested of [false, true]) {
    for (const { captures } of matches) {
      const value = captures.find(c => c.tag === "object_value");
      const outer = captures.find(c => c.tag === "outer_object");
      if (!value || nested !== !!outer) continue;
      const key = captureKey(unwrapInitializer(value));
      if (!outer) heldObjects.add(key);
      else if (heldObjects.has(captureKey(outer))) nestedObjects.push(key);
    }
  }
  for (const key of nestedObjects) heldObjects.add(key);
  for (const match of matches) {
    const holdingObject = match.captures.find(c => c.tag === "holding_object");
    if (holdingObject && !heldObjects.has(captureKey(holdingObject))) continue;
    let kindCapture = match.captures.find(c => KIND_MAP[c.tag]);
    // Kotlin's grammar puts an accessor on its own line beside the property, not in it.
    const accessorEnd = match.captures.filter(c => c.tag === "accessor_end").at(-1);
    if (kindCapture && accessorEnd) kindCapture = { ...kindCapture, endRow: accessorEnd.endRow, endCol: accessorEnd.endCol };
    if (kindCapture?.tag === "anonymous_class" && namedClasses.has(captureKey(kindCapture))) continue;
    const overloadScope = match.captures.find(c => c.tag === "ts_overload");
    const overloadName = overloadScope && match.captures.find(c => c.tag === "name");
    if (overloadScope && overloadName && implemented.has(`${captureKey(overloadScope)}:${captureText(lines, overloadName)}`)) continue;
    const declaration = match.captures.find(c => c.tag === "c_declarator");
    const declaredName = declaration && findFunctionName(declaration);
    const namedDeclarator = declaredName && namedDeclarators.get(declaredName);
    if (kindCapture?.tag === "c_declaration" && !namedDeclarator) continue;
    const nameCapture = match.captures.find(c => c.tag === "name")
      ?? (kindCapture?.tag === "c_declaration" ? declaredName : undefined)
      ?? (kindCapture?.tag === "func" && (language === "c" || language === "cpp")
        ? findFunctionName(kindCapture)
        : undefined);
    if (!kindCapture) continue;
    if (language === "scala") kindCapture = trimScalaBody(kindCapture, lines);
    let initializer = match.captures.find(c => c.tag === "initializer_value");
    let initializerBody: RawCapture | undefined;
    if (initializer) {
      initializer = unwrapInitializer(initializer);
      initializerBody = initializerBodies.get(captureKey(initializer));
      if (!initializerBody) continue;
    }
    if (kindCapture.tag === "tdef" && goTypeGroups.has(
      `${kindCapture.startRow}:${kindCapture.startCol}:${kindCapture.endRow}:${kindCapture.endCol}`)) continue;

    const startRow = kindCapture.startRow;
    // An end at column 0 is just past a newline: the node's last line is the one
    // before. A TOML table and an indented Scala 3 body end where the next
    // declaration starts, and that line is not theirs.
    const endRow = kindCapture.endCol === 0 && kindCapture.endRow > startRow
      ? kindCapture.endRow - 1
      : kindCapture.endRow;
    const accessor = match.captures.find(c => c.tag === "accessor");
    const accessorKeyword = accessor ? captureText(lines, accessor) : pythonAccessors.get(`${startRow}:${kindCapture.startCol}`);
    const kind = accessorKeyword === "get" ? "getter" : accessorKeyword === "set" ? "setter"
      : accessorKeyword === "delete" ? "method" : KIND_MAP[kindCapture.tag];
    // The CLI prints `text` only for one-row captures and cuts it at the first
    // backtick, so names come from the source range. A zero-width MISSING node
    // from error recovery leaves nothing to read and stays `anonymous`.
    let name = (nameCapture && captureText(lines, nameCapture)) || "anonymous";
    for (let table = match.captures.find(c => c.tag === "lua_owner"); table;) {
      const named = luaTables.get(captureKey(table));
      if (named) name = `${named.name}.${name}`;
      table = named?.owner;
    }
    if (accessorKeyword) name = `${accessorKeyword} ${name}`;
    // A protocol/trait and its extension/companion can share an owner name.
    // Keep a new requirement independently addressable without shadowing an
    // implementation that already unfolded through Owner.method.
    if (match.captures.some(c => c.tag === "method_requirement")) name = `requirement ${name}`;
    if (kindCapture.tag === "ctor") {
      const parameters = match.captures.find(c => c.tag === "parameters");
      if (parameters) name += captureLines(lines, parameters).join(" ").replace(/\s+/g, " ").trim();
    }
    if (kindCapture.tag === "kotlin_ctor") {
      const parameters = match.captures.find(c => c.tag === "parameters");
      name = "constructor" + (parameters ? captureLines(lines, parameters).join(" ").replace(/\s+/g, " ").trim() : "");
    }
    if (kindCapture.tag === "swift_init") name += swiftSignature(`${startRow}:${kindCapture.startCol}`);
    // These have only a type to go by, which already names a trait or class.
    if (match.captures.some(c => c.tag === "unnamed_given")) name = `given ${name}`;
    if (match.captures.some(c => c.tag === "extension")) name = `extension ${name}`;
    // A class has many Haskell instances: the types tell `Show Tree` from `Show Leaf`.
    const instanceTypes = match.captures.find(c => c.tag === "instance_types");
    if (instanceTypes) name += ` ${captureText(lines, instanceTypes)}`;
    // `pattern Add x y` nests one node per argument, so its name is read off the front.
    if (match.captures.some(c => c.tag === "applied_pattern")) name = name.split(/[\s{]/)[0];
    const receiver = match.captures.find(c => c.tag === "receiver");
    let receiverText = receiver && captureLines(lines, receiver).join(" ").trim();
    if (language === "go" && receiverText) receiverText = receiverText.replace(/^\*\s*/, "");
    // `Stack[T].Len` and `Stack<T>.len` can also be asked for as `Stack.Len`.
    let shortName: string | undefined;
    if (language === "go" && receiverText?.includes("[")) shortName = `${receiverText.replace(/\s*\[[\s\S]*$/, "")}.${name}`;
    if (kindCapture.tag === "impl_def" && language === "rust" && /^[\p{L}\p{M}\p{N}_:]+\s*</u.test(name)) shortName = name.slice(0, name.indexOf("<")).trimEnd();
    if (receiverText) name = `${receiverText}.${name}`;

    let signature: string;
    if ((language === "rust" && ["rust_signature", "tdef", "const_def"].includes(kindCapture.tag))
      || kindCapture.tag === "c_declaration") {
      // These declarations end at their semicolon; there is no function body
      // from which the generic signature extractor could infer a boundary.
      signature = captureText(lines, decoratedRanges.get(`${startRow}:${kindCapture.startCol}`) ?? kindCapture);
    } else if (language === "markdown" && kind === "section") {
      // Setext heading paragraphs include a trailing newline (and can span
      // lines), so the CLI prints only their range, without a `text` value.
      if (nameCapture && !nameCapture.text) {
        name = captureLines(lines, nameCapture).join(" ").trim().replace(/\s+/g, " ");
      }
      // Markdown permits indentation and container prefixes before a heading.
      // Its native marker is authoritative even inside a list or block quote;
      // a regex over the whole source line would mistake those headings for H1.
      const marker = match.captures.find(c => c.tag === "atx_marker");
      // `## Setup ##`: an ATX heading may close with hashes that are not its text.
      if (marker) name = name.replace(/[ \t]+#+[ \t]*$/, "");
      const level = marker ? captureText(lines, marker).length
        : match.captures.some(c => c.tag === "setext_h2") ? 2 : 1;
      signature = `${"#".repeat(level)} ${name}`;
    } else if (language === "markdown" && kind === "code") {
      const langTag = name !== "anonymous" ? name : "";
      signature = langTag ? "```" + langTag : "```";
    } else if (language === "markdown" && kind === "metadata") {
      signature = "---frontmatter---";
    } else if (language === "markdown" && kind === "reference") {
      signature = lines[startRow]?.trim() || name;
    } else if (SIGNATURE_END_LANGUAGES.has(language)) {
      // A Python, Ruby or Lua body is not braced: a `{` in it opens a dict, a
      // hash, a block or a table. The parse tree marks where the signature ends,
      // after the last of its parameters, return type or superclass, or else
      // after the name.
      const end = match.captures
        .filter(c => c.tag === "sig_end")
        .reduce<RawCapture | undefined>((last, c) => !last || c.endRow > last.endRow
          || (c.endRow === last.endRow && c.endCol > last.endCol) ? c : last, undefined)
        // A type statement has no body: it ends with the type it names.
        ?? (kindCapture.tag === "tdef" ? kindCapture : nameCapture ?? kindCapture);
      signature = captureText(lines, { ...kindCapture, endRow: end.endRow, endCol: end.endCol });
    } else {
      // Export wrappers start before their direct declaration. Preserve only
      // the export keywords that end that prefix: decorators belong to the
      // wrapper (`@Injectable() export class`), and a containing exported
      // class must not prefix its methods.
      let exportPrefix = "";
      if (kind !== "method") {
        // A class variable is captured at its declarator, after `export const`.
        const start = match.captures.find(c => c.tag === "signature_prefix") ?? kindCapture;
        for (const capture of exportIndex.containing(kindCapture)) {
          const prefix = captureLines(lines, { ...capture, endRow: start.startRow, endCol: start.startCol })
            .join("\n").replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ")
            .replace(/\s+/g, " ").trim();
          const exportKeywords = prefix.match(/(?:^|\s)(export(?: default)?(?: declare)?)$/);
          if (exportKeywords) {
            exportPrefix = `${exportKeywords[1]} `;
            break;
          }
        }
      }
      // Extract the declaration independently: prefix comments may contain
      // braces or span more rows than the declaration signature budget.
      if (kindCapture.tag === "ts_signature") {
        // A declared function has no body. Braces in its parameter or return
        // types belong to the signature, which can span multiple lines.
        signature = exportPrefix + captureText(lines, kindCapture);
      } else if (match.captures.some(c => c.tag === "native_signature")) {
        // Parameter patterns, defaults, annotations and return types can all
        // contain braces. Only the parsed body marks the end of the header.
        // A bodyless declaration ends at its own native range.
        const start = match.captures.find(c => c.tag === "signature_start") ?? kindCapture;
        const body = initializerBody ?? match.captures.find(c => c.tag === "signature_body");
        const prefix = match.captures.find(c => c.tag === "signature_prefix");
        // TypeScript keeps an abstract method's explicit terminator beside
        // the signature node. Preserve that token without taking a neighbour.
        const end = signatureTerminators.get(`${start.startRow}:${start.startCol}`) ?? start;
        const header = captureText(lines, body
          ? { ...start, endRow: body.startRow, endCol: body.startCol }
          : { ...start, endRow: end.endRow, endCol: end.endCol });
        // Each comma-separated function variable starts at its own declarator,
        // while retaining the shared const/let/var keyword and export prefix.
        signature = exportPrefix + (prefix ? captureText(lines, prefix) + " " : "") + header;
        // A macro continued on the next line leaves its backslash in the header.
        if (kindCapture.tag === "macro_def") signature = signature.replace(/\s*\\$/, "");
      } else if (kindCapture.tag === "tdef" && !captureText(lines, kindCapture).replace(/\{\s*\}/g, "").includes("{")) {
        // An alias without braces has no body to leave out, and the type it
        // names can start on the next line. Empty braces are part of a type:
        // `map[string]struct{}`, `func(args map[string]interface{}) error`.
        signature = exportPrefix + captureText(lines, kindCapture);
      } else {
        signature = exportPrefix + extractSignatureFromLines(lines, startRow, endRow, kindCapture.startCol);
      }
    }
    // `@media print` has no name but its condition, read whole: long ones can differ
    // only past the signature budget.
    if (match.captures.some(c => c.tag === "css_group")) name = signature.replace(/\s+/g, " ");
    if (language !== "markdown" && signature.length > 200) {
      signature = outlinePrefix(signature, 197) + "...";
    }

    // An anonymous class owns its methods, or they would pass for methods of the
    // class around it. Its header (`new Runnable()`) is the only name it has.
    if (kindCapture.tag === "anonymous_class") name = signature;

    const commentStartRow = kindCapture.tag === "c_declaration"
      ? decoratedRanges.get(`${startRow}:${kindCapture.startCol}`)?.startRow ?? startRow
      : startRow;
    const comment = language === "markdown" ? undefined : findCommentAbove(lines, commentStartRow, language, docRows);
    const body = match.captures.find(c => c.tag === "body");
    const docstringCapture = body && pythonDocstrings.get(`${body.startRow}:${body.startCol}`);
    const docstring = docstringCapture
      ? pythonDocstringText(lines, docstringCapture)
      : undefined;

    const sym: CodeSymbol = {
      name,
      ...(shortName && { shortName }),
      kind,
      signature,
      // A Python docstring goes first, so that it is the summary line: the
      // comment found above a definition can be just its decorator
      // (`@dataclass`), which stays searchable after it.
      jsdoc: [docstring, comment].filter(Boolean).join("\n") || undefined,
      lineStart: decoratedRanges.get(`${startRow}:${kindCapture.startCol}`)?.startRow ?? startRow,
      lineEnd: endRow,
      exported: isExported(nameCapture?.text || name, kindCapture, exportIndex.hasContaining, lines, language),
    };

    if (CONTAINER_KINDS.has(kind) || LANGUAGE_CONTAINER_KINDS[language]?.has(kind)) {
      sym.children = [];
      containers.push({ sym, range: kindCapture });
    }

    if (kindCapture.tag === "anonymous_class") anonymousClasses.add(sym);
    if (kindCapture.tag === "haskell_signature") haskellSignatures.add(sym);
    if (match.captures.some(c => c.tag === "scala_object")) scalaObjects.add(sym);
    if (kindCapture.tag === "c_declaration" && namedDeclarator) callableNames.set(sym, captureText(lines, namedDeclarator));
    if (language === "cpp" && kindCapture.tag === "func" && nameCapture) {
      const declarator = namedDeclarators.get(nameCapture);
      if (declarator) cppDefinitionNames.set(sym, captureText(lines, declarator));
    }
    const parameters = match.captures.filter(c => c.tag === "overload_parameters");
    if (parameters.length) {
      // Kotlin extensions also overload across receivers, and one can read like a
      // member of its receiver; Scala can take several lists.
      const extended = match.captures.find(c => c.tag === "overload_receiver");
      callableNames.set(sym, (extended ? `extension ${captureText(lines, extended)}.` : "") + name
        + parameters.map(list => captureText(lines, list).replace(/\s+/g, " ")).join(""));
    }
    if (match.captures.some(c => c.tag === "swift_function")) {
      callableNames.set(sym, name + swiftSignature(`${startRow}:${kindCapture.startCol}`));
    }
    const trait = match.captures.find(c => c.tag === "implemented_trait");
    if (trait) implementedTraits.set(sym, captureText(lines, trait));
    ranges.set(sym, decoratedRanges.get(`${startRow}:${kindCapture.startCol}`) ?? kindCapture);
    const aliasedType = match.captures.find(c => c.tag === "aliased_type");
    if (aliasedType) aliasedTypes.set(sym, aliasedType);
    symbols.push(sym);
  }

  if (language === "markdown") {
    const codeBlocksByRange = new Map<string, CodeSymbol>();
    const duplicateCodeBlocks = new Set<CodeSymbol>();
    for (const sym of symbols) {
      if (sym.kind !== "code") continue;
      const rangeKey = `${sym.lineStart}:${sym.lineEnd}`;
      const existing = codeBlocksByRange.get(rangeKey);
      if (existing) {
        if (sym.name !== "anonymous") {
          duplicateCodeBlocks.add(existing);
          codeBlocksByRange.set(rangeKey, sym);
        } else {
          duplicateCodeBlocks.add(sym);
        }
      } else {
        codeBlocksByRange.set(rangeKey, sym);
      }
    }
    if (duplicateCodeBlocks.size > 0) {
      const filtered = symbols.filter(s => !duplicateCodeBlocks.has(s));
      symbols.length = 0;
      symbols.push(...filtered);
    }
  }

  // A Zig doctest is named by the declaration it documents (`test add`
  // documents `fn add`), so its identity keeps the keyword and both stay
  // unfoldable.
  if (language === "zig") {
    for (const sym of symbols) if (ranges.get(sym)?.tag === "doctest") sym.name = `test ${sym.name}`;
  }

  // `#ifdef` can pick between a macro and a function of one name, and that name
  // stays the function's.
  if (language === "c" || language === "cpp") {
    const others = new Set(symbols.filter(sym => sym.kind !== "macro").map(sym => sym.name));
    for (const sym of symbols) if (sym.kind === "macro" && others.has(sym.name)) sym.name = `macro ${sym.name}`;
    // Each branch can define the macro its own way; number the later ones.
    const defined = new Map<string, number>();
    for (const sym of symbols) {
      if (sym.kind !== "macro") continue;
      const count = (defined.get(sym.name) ?? 0) + 1;
      defined.set(sym.name, count);
      if (count > 1) sym.name = `${sym.name} (${count})`;
    }
  }

  // A named typedef can capture both the alias and its same-named struct.
  // Retain one structural symbol, with the enclosing typedef source range.
  const duplicateAliases = new Set<CodeSymbol>();
  if (language === "c" || language === "cpp") {
    const structures = new Map<string, typeof containers>();
    for (const container of containers) {
      const entries = structures.get(container.sym.name) ?? [];
      entries.push(container);
      structures.set(container.sym.name, entries);
    }
    for (const alias of symbols.filter(symbol => symbol.kind === "type")) {
      const range = ranges.get(alias)!;
      const aliasedType = aliasedTypes.get(alias);
      if (!aliasedType) continue;
      // Only the direct type expression denotes the typedef's underlying type.
      // A nested struct may share the alias name while denoting a distinct type.
      const structure = structures.get(alias.name)?.find(({ range: inner }) =>
        inner.startRow === aliasedType.startRow && inner.startCol === aliasedType.startCol
        && inner.endRow === aliasedType.endRow && inner.endCol === aliasedType.endCol);
      if (!structure) continue;
      structure.sym.lineStart = alias.lineStart;
      structure.sym.lineEnd = alias.lineEnd;
      structure.sym.signature = alias.signature;
      structure.range = range;
      ranges.set(structure.sym, range);
      duplicateAliases.add(alias);
    }
  }

  // A Haskell function is written as one equation per pattern, each its own
  // node. Equations with only blank or comment lines between them are one
  // function: extend the first over the rest and drop those.
  if (language === "haskell") {
    // Only an equation that starts its line can join the one before, which must
    // end its own: two one-line `let { go x = … }` helpers on adjacent lines
    // belong to different functions. The first can follow `let` or `where`.
    const withoutComments = (text: string) => {
      // Block comments nest: blank the innermost ones until none is left. A
      // space keeps the text around one from forming a new comment marker.
      for (let previous = ""; previous !== text;) {
        previous = text;
        text = text.replace(/\{-(?:(?!\{-|-\})[\s\S])*-\}/g, " ");
      }
      return text.replace(/--.*/g, "").trim();
    };
    const startsLine = (range: RawCapture) => !lines[range.startRow].slice(0, range.startCol).trim();
    const endsLine = (range: RawCapture) => !withoutComments(lines[range.endRow].slice(range.endCol));
    const previousAtColumn = new Map<number, CodeSymbol>();
    for (const sym of symbols) {
      if (sym.kind !== "function") continue;
      const range = ranges.get(sym)!;
      const first = previousAtColumn.get(range.startCol);
      const firstRange = first && ranges.get(first)!;
      // `(<+>) [] ys` and `(x:xs) <+> ys` are equations of one operator.
      if (first && bareHaskellOperators(first.name) === bareHaskellOperators(sym.name) && firstRange
        && startsLine(range) && endsLine(firstRange)
        && !withoutComments(lines.slice(first.lineEnd + 1, range.startRow).join("\n"))) {
        for (const capture of haskellDefaults) {
          if (rangeContains(capture, firstRange) && rangeContains(firstRange, capture)) {
            capture.endRow = range.endRow;
            capture.endCol = range.endCol;
          }
        }
        firstRange.endRow = range.endRow;
        firstRange.endCol = range.endCol;
        first.lineEnd = sym.lineEnd;
        duplicateAliases.add(sym);
        const index = containers.findIndex(container => container.sym === sym);
        if (index !== -1) containers.splice(index, 1);
      } else {
        previousAtColumn.set(range.startCol, sym);
      }
    }
    // `area :: Shape -> Double` right above `area` holds its type, and its comment.
    const functions = new Map(symbols.filter(sym => sym.kind === "function" && !duplicateAliases.has(sym))
      .map(sym => [ranges.get(sym)!.startRow, sym]));
    for (const { captures } of matches) {
      const type = captures.find(c => c.tag === "haskell_type");
      const typedName = captures.find(c => c.tag === "haskell_typed_name");
      if (!type || !typedName || !startsLine(type)) continue;
      let row = type.endRow + 1;
      while (row < lines.length && !functions.has(row) && !withoutComments(lines[row])) row++;
      const implementation = functions.get(row);
      if (!implementation || ranges.get(implementation)!.startCol !== type.startCol
        || bareHaskellOperators(implementation.name) !== bareHaskellOperators(captureText(lines, typedName))) continue;
      implementation.signature = captureText(lines, type);
      if (implementation.signature.length > 200) implementation.signature = outlinePrefix(implementation.signature, 197) + "...";
      implementation.jsdoc = findCommentAbove(lines, type.startRow, language, docRows) ?? implementation.jsdoc;
    }
  }

  // The latest containing start is the nearest lexical container, so a nested
  // class's method is attached once instead of also appearing on every ancestor.
  containers.sort((a, b) => b.range.startRow - a.range.startRow
    || b.range.startCol - a.range.startCol);
  const containing = indexContainers(containers);
  // A typeclass signature and its default implementation describe one method:
  // the default takes the signature's type and comment. An adjacent pair
  // unfolds as one range. When another declaration sits between them, retain
  // both narrow ranges so unfolding includes the type without a neighbouring method.
  // Grouped names (`f, g :: …`) share the signature's range, so they never
  // count as being between.
  for (const signature of haskellSignatures) {
    const signatureRange = ranges.get(signature)!;
    const owner = containing(signatureRange);
    const implementation = symbols.find(candidate => candidate.kind === "function"
      && bareHaskellOperators(candidate.name) === bareHaskellOperators(signature.name)
      && haskellDefaults.some(capture => {
        const range = ranges.get(candidate)!;
        return capture.startRow === range.startRow && capture.startCol === range.startCol
          && capture.endRow === range.endRow && capture.endCol === range.endCol;
      })
      && containing(ranges.get(candidate)!, candidate) === owner);
    if (implementation) {
      const implementationRange = ranges.get(implementation)!;
      // The type names an operator `(<+>)`, its default just `<+>`.
      implementation.name = signature.name;
      implementation.signature = signature.signature;
      implementation.jsdoc = signature.jsdoc ?? implementation.jsdoc;
      duplicateAliases.add(signature);
      const [earlier, later] = implementationRange.startRow < signatureRange.startRow
        || (implementationRange.startRow === signatureRange.startRow && implementationRange.startCol <= signatureRange.startCol)
        ? [implementationRange, signatureRange] : [signatureRange, implementationRange];
      const separated = symbols.some(sym => {
        const range = ranges.get(sym)!;
        return (range.startRow > earlier.endRow || (range.startRow === earlier.endRow && range.startCol >= earlier.endCol))
          && (range.startRow < later.startRow || (range.startRow === later.startRow && range.startCol < later.startCol));
      });
      if (!separated) {
        implementation.lineStart = earlier.startRow;
        implementation.lineEnd = later.endRow;
        ranges.set(implementation, { ...implementationRange, startRow: earlier.startRow, startCol: earlier.startCol,
          endRow: later.endRow, endCol: later.endCol });
      } else {
        implementation.unfoldRanges = [earlier, later].map(range => ({
          lineStart: range.startRow,
          lineEnd: range.endRow,
          columnStart: range.startCol,
          columnEnd: range.endCol,
        }));
      }
    }
  }
  const nested = new Set<CodeSymbol>(duplicateAliases);
  for (const sym of symbols) {
    if (duplicateAliases.has(sym)) continue;
    const range = ranges.get(sym)!;
    const owner = containing(range, sym);
    // A Ruby `def` inside `class << self` defines a class method, so it is named
    // like `def self.x` — unless a class or module opened in that block is nearer.
    if (sym.kind === "function" && singletonScopes.some(scope => rangeContains(scope, range)
      && (!owner || rangeContains(owner.range, scope)))) {
      sym.name = `self.${sym.name}`;
      sym.kind = "method";
    }
    if (owner) {
      if (sym.kind === "function" && owner.sym.kind !== "namespace" && (language !== "haskell" || owner.sym.kind === "class" || owner.sym.kind === "impl")) sym.kind = "method";
      owner.sym.children!.push(sym);
      nested.add(sym);
    }
  }

  if (language === "swift") {
    // Subscripts can differ in their return type alone.
    for (const { children = [] } of symbols) {
      const subscripts = children.filter(child => /^(?:requirement )?subscript\b/.test(child.name));
      const repeated = subscripts.filter(child => subscripts.some(other => other !== child && other.name === child.name));
      for (const child of repeated) {
        child.shortName = child.name;
        child.name += ` ${child.signature.slice(child.signature.lastIndexOf("->"))}`;
      }
    }
  }

  // Pascal declares a class method inside the class and implements it later as
  // `procedure TClass.Method`, outside the class range. Move the body range
  // onto the declared member so the method unfolds once, then merge interface
  // declarations with their implementations. Pascal identifiers and keywords
  // are case-insensitive; keep original spelling for display and compare up to
  // the semicolon that ends the routine header, so `overload`/`virtual`
  // directives on either side do not split a declaration from its body.
  // Semicolons inside the parameter list separate parameter groups, so they
  // are skipped: `Run(A: Integer; B: Integer)` and `Run(A: Integer; B: String)`
  // are different overloads.
  if (language === "pascal") {
    // A one-line body and its header have equal line counts. Prefer the native
    // definition before comparing spans, so its body cannot be overwritten.
    const preferRoutine = (candidate: RawCapture, current: RawCapture): boolean => {
      if (candidate.tag !== current.tag) return candidate.tag === "func";
      const rows = candidate.endRow - candidate.startRow - (current.endRow - current.startRow);
      return rows > 0 || (rows === 0 && candidate.endCol - candidate.startCol > current.endCol - current.startCol);
    };
    const signatureKey = (signature: string): string => {
      let parenDepth = 0;
      for (let index = 0; index < signature.length; index++) {
        const character = signature[index];
        if (character === "(") parenDepth++;
        else if (character === ")") parenDepth = Math.max(0, parenDepth - 1);
        else if (character === ";" && parenDepth === 0) return signature.slice(0, index + 1).toLowerCase();
      }
      return signature.toLowerCase();
    };
    for (const sym of symbols) {
      if (nested.has(sym) || (sym.kind !== "function" && sym.kind !== "method")) continue;
      const dot = sym.name.lastIndexOf(".");
      if (dot <= 0) continue;
      const ownerName = sym.name.slice(0, dot);
      const leafName = sym.name.slice(dot + 1);
      // Advanced records (`record_definition`, kind "struct") carry methods too.
      const owner = containers.find(container =>
        (container.sym.kind === "class" || container.sym.kind === "struct") && container.sym.name.toLowerCase() === ownerName.toLowerCase());
      if (!owner?.sym.children) continue;
      const signature = sym.signature.replace(
        new RegExp(`^((?:class\\s+)?(?:procedure|function|constructor|destructor|operator)\\s+)${ownerName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.`, "i"),
        "$1",
      );
      const member = owner.sym.children.find(child => child.name.toLowerCase() === leafName.toLowerCase()
        && signatureKey(child.signature) === signatureKey(signature));
      if (!member) continue;
      // A definition's header matches the same member as the definition body;
      // it is redundant either way, only its larger range may be applied.
      nested.add(sym);
      const candidate = ranges.get(sym)!;
      const current = ranges.get(member)!;
      if (!preferRoutine(candidate, current)) continue;
      member.signature = signature;
      member.lineStart = sym.lineStart;
      member.lineEnd = sym.lineEnd;
      ranges.set(member, candidate);
    }

    const declarations = new Map<string, CodeSymbol>();
    for (const sym of symbols) {
      if (nested.has(sym) || (sym.kind !== "function" && sym.kind !== "method")) continue;
      if (sym.name.includes(".")) continue;
      const key = `${sym.name.toLowerCase()}|${signatureKey(sym.signature)}`;
      const previous = declarations.get(key);
      if (!previous) {
        declarations.set(key, sym);
        continue;
      }
      const keep = preferRoutine(ranges.get(sym)!, ranges.get(previous)!) ? sym : previous;
      declarations.set(key, keep);
      nested.add(keep === sym ? previous : sym);
    }

    // A standalone routine declared in the interface is a function, not a
    // method: it only became a method because Pascal declares routines with
    // the same node type used for class members.
    for (const sym of symbols) {
      if (!nested.has(sym) && sym.kind === "method" && !sym.name.includes(".")) sym.kind = "function";
    }
  }

  const roots = symbols.filter(s => !nested.has(s));
  // `function Button() {}` can be exported further down, by `export { Button };` or
  // `export default Button;`. A local function of that name is not what it exports.
  const exportedNames = new Set(matches.flatMap(match => match.captures.filter(c => c.tag === "exported_name").map(c => captureText(lines, c))));
  if (exportedNames.size) {
    const markExported = (sym: CodeSymbol): void => {
      sym.exported = true;
      sym.children?.forEach(markExported);
    };
    for (const sym of roots) {
      if (sym.exported || sym.kind === "method" || !exportedNames.has(sym.name)) continue;
      const range = ranges.get(sym)!;
      // Two functions of one `const` share a range; neither is inside the other.
      const isLocal = roots.some(other => rangeContains(ranges.get(other)!, range) && !rangeContains(range, ranges.get(other)!));
      if (!isLocal) markExported(sym);
    }
  }
  if (anonymousClasses.size) {
    // Two `new Runnable()` in one class need two names to stay addressable.
    for (const siblings of [roots, ...symbols.map(symbol => symbol.children ?? [])]) {
      const seen = new Map<string, number>();
      for (const symbol of siblings) {
        if (!anonymousClasses.has(symbol)) continue;
        const count = (seen.get(symbol.name) ?? 0) + 1;
        seen.set(symbol.name, count);
        if (count > 1) symbol.name += ` #${count}`;
      }
    }
  }
  if (callableNames.size || cppDefinitionNames.size) {
    // Keep the existing bare name when it is unambiguous. Declarations and
    // functions sharing a sibling name gain their native parameter spelling:
    // overloads remain addressable, and a prototype cannot shadow the old
    // bare-name lookup of a function body in the same source file.
    const disambiguate = (siblings: CodeSymbol[]) => {
      const counts = new Map<string, number>();
      const definitionCounts = new Map<string, number>();
      const declarationNames = new Set<string>();
      for (const symbol of siblings) {
        counts.set(symbol.name, (counts.get(symbol.name) ?? 0) + 1);
        if (cppDefinitionNames.has(symbol)) definitionCounts.set(symbol.name, (definitionCounts.get(symbol.name) ?? 0) + 1);
        else if (callableNames.has(symbol)) declarationNames.add(callableNames.get(symbol)!);
      }
      for (const symbol of siblings) {
        // A lone definition keeps its bare name even when a prototype precedes
        // it. Multiple C++ bodies need their full native declarators (including
        // const/ref qualifiers); keep existing prototype identities if one has
        // exactly the same spelling as a definition.
        const overloadedDefinition = (definitionCounts.get(symbol.name) ?? 0) > 1
          ? cppDefinitionNames.get(symbol) : undefined;
        const callableName = overloadedDefinition ?? callableNames.get(symbol);
        if (callableName && counts.get(symbol.name)! > 1) {
          if ((language !== "c" && language !== "cpp") || overloadedDefinition) symbol.shortName = symbol.name;
          symbol.name = overloadedDefinition && declarationNames.has(callableName)
            ? `definition ${callableName}` : callableName;
        }
      }
      // A Swift type and its extensions share one owner path, so their members
      // are counted together: a lone `Type.run` in an extension would otherwise
      // take the bare name from the first `run`.
      const members = new Map<string | CodeSymbol, CodeSymbol[]>();
      for (const symbol of siblings) {
        if (!symbol.children) continue;
        const owner = language === "swift" ? symbol.name : symbol;
        members.set(owner, [...(members.get(owner) ?? []), ...symbol.children]);
      }
      for (const group of members.values()) disambiguate(group);
      if (language === "java") {
        // Constructors already include parameters. A legal same-named method
        // can acquire that exact identity above; keep the constructor's name.
        const finalCounts = new Map<string, number>();
        for (const symbol of siblings) finalCounts.set(symbol.name, (finalCounts.get(symbol.name) ?? 0) + 1);
        for (const symbol of siblings) {
          if (symbol.shortName && finalCounts.get(symbol.name)! > 1) symbol.name = `method ${symbol.name}`;
        }
      }
    };
    disambiguate(roots);
  }
  if (scalaObjects.size) {
    // A member that a companion object and its type both have needs two lookup
    // names. The object's plain name stays as an alias for its other members.
    const disambiguate = (siblings: CodeSymbol[]) => {
      const typeMembers = new Set(siblings.filter(symbol => !scalaObjects.has(symbol))
        .flatMap(symbol => (symbol.children ?? []).map(member => `${symbol.name}.${member.shortName ?? member.name}`)));
      for (const symbol of siblings) {
        if (scalaObjects.has(symbol) && symbol.children?.some(member => typeMembers.has(`${symbol.name}.${member.shortName ?? member.name}`))) {
          symbol.shortName = symbol.name;
          symbol.name = `object ${symbol.name}`;
        }
        if (symbol.children) disambiguate(symbol.children);
      }
    };
    disambiguate(roots);
  }
  if (implementedTraits.size) {
    // Keep existing unambiguous paths. Distinguish trait impls when a sibling
    // inherent or trait impl for the same receiver would otherwise shadow one.
    const disambiguate = (siblings: CodeSymbol[]) => {
      const receivers = new Set<string>();
      const repeated = new Set<string>();
      for (const symbol of siblings) {
        if (symbol.kind !== "impl") continue;
        if (receivers.has(symbol.name)) repeated.add(symbol.name);
        receivers.add(symbol.name);
      }
      for (const symbol of siblings) {
        const trait = implementedTraits.get(symbol);
        if (trait && repeated.has(symbol.name)) symbol.name = `<${symbol.name} as ${trait}>`;
        if (symbol.children) disambiguate(symbol.children);
      }
    };
    disambiguate(roots);
  }
  // Preserve declaration wrappers for source extraction without changing the
  // outline's declaration lines or lexical ownership ranges.
  for (const [symbol, range] of ranges) {
    const terminator = signatureTerminators.get(`${range.startRow}:${range.startCol}`);
    let sourceRange = terminator ? { ...range, endRow: terminator.endRow, endCol: terminator.endCol } : range;
    let wrapper: RawCapture | undefined;
    while ((wrapper = unfoldWrappers.get(`${sourceRange.startRow}:${sourceRange.startCol}`))) {
      const sameStart = wrapper.startRow === sourceRange.startRow && wrapper.startCol === sourceRange.startCol;
      const end = wrapper.endRow > sourceRange.endRow
        || (wrapper.endRow === sourceRange.endRow && wrapper.endCol > sourceRange.endCol) ? wrapper : sourceRange;
      sourceRange = { ...wrapper, endRow: end.endRow, endCol: end.endCol };
      if (sameStart) break;
    }
    ranges.set(symbol, sourceRange);
  }
  return { symbols: roots, imports, ranges, docRows };
}

// `class WIDGETS_EXPORT Button : public Widget {` has a macro where the C and C++
// grammars expect the name, and they read the class as a function called `Button`.
// Spaces of the same width take its place. In `enum MODE mode : 2;` and
// `struct POINT p{1, 2};` the first name is a type: no body, or one without a `;`.
const MACRO_BEFORE_NAME = /\b(?:class|struct|union|enum)(\s+(?:[A-Z][A-Z0-9_]*\s+)+)(?=(?!final\b)[A-Za-z_])/g;
const REST_OF_TYPE_HEADER = /^\w+(?:::\w+)*(?:\s*<[^]*>)?(?:\s+final)?\s*(?::[^:][^]*)?$/;

function blankExportMacros(content: string): string {
  // One pass over the text between `;`, `{` and `}`. A single pattern for the whole
  // header rescans it from every keyword, which takes minutes on a hostile file.
  return content.replace(/([^;{}]*)([;{}]|$)/g, (chunk: string, header: string, end: string, offset: number) => {
    if (end !== "{") return chunk;
    const macro = [...header.matchAll(MACRO_BEFORE_NAME)].at(-1);
    if (!macro) return chunk;
    const nameStart = macro.index + macro[0].length;
    if (!REST_OF_TYPE_HEADER.test(header.slice(nameStart))) return chunk;
    const initializer = /[^;{}]*\}\s*[;,]/y;
    initializer.lastIndex = offset + chunk.length;
    if (!/\benum\b/.test(header) && initializer.test(content)) return chunk;
    const macroStart = nameStart - macro[1].length;
    return header.slice(0, macroStart) + macro[1].replace(/\S/g, " ") + header.slice(nameStart) + end;
  });
}

// `class Cache(store: Store) : Store by store {` ends in what the Kotlin grammar
// reads as a call with a lambda, `store { … }`. Spaces in place of `by store` leave
// a superclass and a class body. A property (`val x by lazy {`) stays as it is.
function blankKotlinDelegate(content: string): string {
  // One pass over the text between `;`, `{` and `}`, as for the export macros.
  return content.replace(/([^;{}]*)([;{}]|$)/g, (chunk: string, text: string, end: string) => {
    if (end !== "{" || !/\sby\s/.test(text)) return chunk;
    // Arguments can hold `val`, `=` and `:`; only the header around them counts.
    let header = text;
    for (let depth = 0; depth < 8 && header.includes("("); depth++) header = header.replace(/\([^()]*\)/g, list => " ".repeat(list.length));
    const delegate = /\sby\s+[\w.]+\s*$/.exec(header);
    const declaration = [...header.matchAll(/\b(?:class|object)\s+\w/g)].at(-1);
    if (!delegate || !declaration) return chunk;
    const supertypes = header.slice(declaration.index, delegate.index);
    if (!supertypes.includes(":") || /[=()]|\b(?:val|var|fun)\b/.test(supertypes)) return chunk;
    return text.slice(0, delegate.index)
      + text.slice(delegate.index).replace(/\S/gu, character => " ".repeat(Buffer.byteLength(character))) + end;
  });
}

// The Kotlin grammar predates `fun interface` and reads its body as a lambda. An
// annotation of the same width parses in its place and leaves every position as it
// was; names and signatures are read from the original text.
function sourceForGrammar(content: string, language: string): string {
  if (language === "kotlin") return blankKotlinDelegate(content).replace(/\bfun(?=\s+interface\s)/g, "@F_");
  if (language === "c" || language === "cpp") {
    return blankExportMacros(content);
  }
  return content;
}

export function parseFile(content: string, filePath: string): FoldedFile {
  return parseFileWithRanges(content, filePath).file;
}

function parseFileWithRanges(content: string, filePath: string): { file: FoldedFile; ranges: Map<CodeSymbol, RawCapture>; docRows: DocRows; headingBlocks?: RawCapture[] } {
  const language = detectSourceLanguage(filePath, content);
  const lines = content.split("\n");

  const grammarPath = resolveGrammarPath(language);
  if (!grammarPath) {
    return { file: {
      filePath, language, symbols: [], imports: [],
      totalLines: lines.length, foldedTokenEstimate: 50,
    }, ranges: new Map(), docRows: new Map() };
  }

  const queryFile = getQueryFile(getQueryKey(language));

  const ext = filePath.slice(filePath.lastIndexOf(".")) || ".txt";
  const tmpDir = mkdtempSync(join(tmpdir(), "smart-src-"));
  const tmpFile = join(tmpDir, `source${ext}`);
  writeFileSync(tmpFile, sourceForGrammar(content, language));

  try {
    const matches = runQuery(queryFile, tmpFile, grammarPath, language);
    const result = buildSymbols(matches, lines, language);
    const headingBlocks = language === "markdown"
      ? matches.flatMap(m => m.captures.filter(c => c.tag === "heading_block"))
      : undefined;

    const folded = formatFoldedView({
      filePath, language,
      symbols: result.symbols, imports: result.imports,
      totalLines: lines.length, foldedTokenEstimate: 0,
    });

    return { file: {
      filePath, language,
      symbols: result.symbols, imports: result.imports,
      totalLines: lines.length,
      foldedTokenEstimate: Math.ceil(folded.length / 4),
    }, ranges: result.ranges, docRows: result.docRows, headingBlocks };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function parseFilesBatch(
  files: Array<{ absolutePath: string; relativePath: string; content: string }>
): Map<string, FoldedFile> {
  const results = new Map<string, FoldedFile>();

  const languageGroups = new Map<string, typeof files>();
  for (const file of files) {
    const language = detectSourceLanguage(file.relativePath, file.content);
    if (!languageGroups.has(language)) languageGroups.set(language, []);
    languageGroups.get(language)!.push(file);
  }

  for (const [language, groupFiles] of languageGroups) {
    const grammarPath = resolveGrammarPath(language);
    if (!grammarPath) {
      for (const file of groupFiles) {
        const lines = file.content.split("\n");
        results.set(file.relativePath, {
          filePath: file.relativePath, language, symbols: [], imports: [],
          totalLines: lines.length, foldedTokenEstimate: 50,
        });
      }
      continue;
    }

    const queryFile = getQueryFile(getQueryKey(language));

    // Capture offsets must refer to the same source used by buildSymbols. A
    // file may have changed or disappeared since search read this batch.
    // Owned names also keep literal newlines out of the CLI's line-based file
    // headers; results still carry the caller's original paths.
    const sourceDir = mkdtempSync(join(tmpdir(), "smart-src-batch-"));
    const batchResults = new Map<string, RawMatch[]>();
    try {
      const sourcePaths = groupFiles.map((file, index) => {
        const sourcePath = join(sourceDir, `${index}${extname(file.relativePath)}`);
        writeFileSync(sourcePath, sourceForGrammar(file.content, language));
        return sourcePath;
      });
      const captures = runBatchQuery(queryFile, sourcePaths, grammarPath, language);
      for (const [index, file] of groupFiles.entries()) {
        batchResults.set(file.absolutePath, captures.get(sourcePaths[index]) ?? []);
      }
    } finally {
      rmSync(sourceDir, { recursive: true, force: true });
    }

    for (const file of groupFiles) {
      const lines = file.content.split("\n");
      const matches = batchResults.get(file.absolutePath) || [];
      const symbolResult = buildSymbols(matches, lines, language);

      const folded = formatFoldedView({
        filePath: file.relativePath, language,
        symbols: symbolResult.symbols, imports: symbolResult.imports,
        totalLines: lines.length, foldedTokenEstimate: 0,
      });

      results.set(file.relativePath, {
        filePath: file.relativePath, language,
        symbols: symbolResult.symbols, imports: symbolResult.imports,
        totalLines: lines.length,
        foldedTokenEstimate: Math.ceil(folded.length / 4),
      });
    }
  }

  return results;
}

export function formatFoldedView(file: FoldedFile): string {
  if (file.language === "markdown") {
    return formatMarkdownFoldedView(file);
  }

  const parts: string[] = [];

  parts.push(`📁 ${file.filePath} (${file.language}, ${file.totalLines} lines)`);
  parts.push("");

  if (file.imports.length > 0) {
    parts.push(`  📦 Imports: ${file.imports.length} statements`);
    for (const imp of file.imports.slice(0, 10)) {
      parts.push(`    ${imp}`);
    }
    if (file.imports.length > 10) {
      parts.push(`    ... +${file.imports.length - 10} more`);
    }
    parts.push("");
  }

  for (const sym of file.symbols) {
    parts.push(formatSymbol(sym, "  "));
  }

  return parts.join("\n");
}

function formatMarkdownFoldedView(file: FoldedFile): string {
  const parts: string[] = [];
  const COL_WIDTH = 56;

  parts.push(`📄 ${file.filePath} (${file.language}, ${file.totalLines} lines)`);

  let isSortedByLineStart = true;
  for (let index = 1; index < file.symbols.length; index++) {
    if (file.symbols[index].lineStart < file.symbols[index - 1].lineStart) {
      isSortedByLineStart = false;
      break;
    }
  }

  // Track the latest heading from strictly earlier lines in O(S) when symbols
  // are in lineStart order; fall back to linear scan for unsorted inputs.
  let currentLineStart = -Infinity;
  let prevLineHeadingLevel = 0;
  let latestHeadingLevel = 0;

  for (const sym of file.symbols) {
    if (isSortedByLineStart && sym.lineStart > currentLineStart) {
      prevLineHeadingLevel = latestHeadingLevel;
      currentLineStart = sym.lineStart;
    }
    if (sym.kind === "section") {
      const hashMatch = sym.signature.match(/^(#{1,6})\s/);
      const level = hashMatch ? hashMatch[1].length : 1;
      latestHeadingLevel = level;
      const indent = "  ".repeat(level);
      const lineRange = `L${sym.lineStart + 1}`;
      const content = `${indent}${sym.signature}`;
      parts.push(`${content.padEnd(COL_WIDTH)}${lineRange}`);
    } else if (sym.kind === "code") {
      const containingLevel = isSortedByLineStart
        ? prevLineHeadingLevel
        : findContainingHeadingLevel(file.symbols, sym.lineStart);
      const indent = "  ".repeat(containingLevel + 1);
      const lineRange = sym.lineStart === sym.lineEnd
        ? `L${sym.lineStart + 1}`
        : `L${sym.lineStart + 1}-${sym.lineEnd + 1}`;
      const content = `${indent}${sym.signature}`;
      parts.push(`${content.padEnd(COL_WIDTH)}${lineRange}`);
    } else if (sym.kind === "metadata") {
      const lineRange = sym.lineStart === sym.lineEnd
        ? `L${sym.lineStart + 1}`
        : `L${sym.lineStart + 1}-${sym.lineEnd + 1}`;
      const content = `  ${sym.signature}`;
      parts.push(`${content.padEnd(COL_WIDTH)}${lineRange}`);
    } else if (sym.kind === "reference") {
      const containingLevel = isSortedByLineStart
        ? prevLineHeadingLevel
        : findContainingHeadingLevel(file.symbols, sym.lineStart);
      const indent = "  ".repeat(containingLevel + 1);
      const lineRange = `L${sym.lineStart + 1}`;
      const content = `${indent}↗ ${sym.name}`;
      parts.push(`${content.padEnd(COL_WIDTH)}${lineRange}`);
    }
  }

  return parts.join("\n");
}

function findContainingHeadingLevel(symbols: CodeSymbol[], lineStart: number): number {
  let bestLevel = 0;
  for (const sym of symbols) {
    if (sym.kind === "section" && sym.lineStart < lineStart) {
      const hashMatch = sym.signature.match(/^(#{1,6})\s/);
      bestLevel = hashMatch ? hashMatch[1].length : 1;
    }
  }
  return bestLevel;
}

// The first line of text in a symbol's comment or docstring, without its markers:
// `/** Returns the id. */` and `"""Returns the id."""` both read `Returns the id.`.
export function docCommentSummary(comment: string): string | undefined {
  // Only a block comment has a closer; a line comment can end in `*/` as text.
  const blockComment = comment.trimStart().startsWith("/*");
  // The blocks of Lua, Haskell, Ruby and Pascal: `--[[ ]]`, `{- | -}`, `=begin`, `{ }`, `(* *)`.
  comment = comment.replace(/^(?:--\[(=*)\[([^]*?)\]\1\]|\{-([^]*?)-\}|=begin\b([^]*?)\n=end|\{([^]*?)\}|\(\*([^]*?)\*\))\s*$/,
    (_, _level, ...texts) => String(texts.slice(0, 5).find(text => text !== undefined)).replace(/^\s*\|/, ""));
  for (const line of comment.split("\n")) {
    let text = line.replace(/^[\s*/]+/, "").replace(/^--+\s*\|?\s*/, "").replace(/^['"`]{3}/, "").replace(/['"`]{3}$/, "").trim();
    if (blockComment) text = text.replace(/\s*\*+\/$/, "");
    if (text) return text;
  }
  return undefined;
}

function formatSymbol(sym: CodeSymbol, indent: string): string {
  const parts: string[] = [];

  const icon = getSymbolIcon(sym.kind);
  const exportTag = sym.exported ? " [exported]" : "";
  const lineRange = sym.lineStart === sym.lineEnd
    ? `L${sym.lineStart + 1}`
    : `L${sym.lineStart + 1}-${sym.lineEnd + 1}`;

  parts.push(`${indent}${icon} ${sym.name}${exportTag} (${lineRange})`);
  parts.push(`${indent}  ${sym.signature}`);

  const summary = sym.jsdoc && docCommentSummary(sym.jsdoc);
  if (summary) {
    parts.push(`${indent}  💬 ${summary}`);
  }

  if (sym.children && sym.children.length > 0) {
    for (const child of sym.children) {
      parts.push(formatSymbol(child, indent + "  "));
    }
  }

  return parts.join("\n");
}

function getSymbolIcon(kind: CodeSymbol["kind"]): string {
  const icons: Record<string, string> = {
    function: "ƒ", method: "ƒ", class: "◆", interface: "◇",
    namespace: "◈", type: "◇", const: "●", variable: "○", export: "→",
    struct: "◆", enum: "▣", trait: "◇", impl: "◈",
    property: "○", getter: "⇢", setter: "⇠", mixin: "◈",
    section: "§", code: "⌘", metadata: "◊", reference: "↗",
  };
  return icons[kind] || "·";
}

// Ruby distinguishes instance methods with # and singleton methods with .
// CSS selectors escape literal dots before adding ownership separators.
export function qualifySymbolName(name: string, parent: string | undefined, language: string, kind?: CodeSymbol["kind"]): string {
  if (language === "ruby" && name.startsWith("::")) return name;
  if (language === "ruby" && kind === "method") {
    if (name.startsWith("self.")) return parent ? `${parent}.${name.slice(5)}` : name;
    if (name.includes(".")) return name;
    return parent ? `${parent}#${name}` : name;
  }
  const segment = language === "css" || language === "scss"
    ? name.replace(/\\/g, "\\\\").replace(/\./g, "\\.") : name;
  return parent ? `${parent}.${segment}` : segment;
}

/**
 * Lookup hints for a failed unfold. Every miss lands in the agent's context,
 * so the hint stays within 1 KiB: names most like the missed one come first,
 * and ties keep roots first, then qualified children offered fairly.
 */
export function formatAvailableSymbols(file: FoldedFile, missedName: string): string {
  const marker = "  ... more symbols omitted; use smart_search to narrow the lookup.";
  const byteBudget = 1024 - Buffer.byteLength(marker) - 1;
  // Split like a smart_search query, plus owner separators (`Foo::bar`, `Foo#bar`).
  const missedParts = missedName.toLowerCase().split(/[\s_\-./:#]+/).filter(part => part.length > 0);
  const candidates: Array<{ line: string; similarity: number }> = [];
  const groups: Array<{ symbols: CodeSymbol[]; parent: string; index: number }> = [];
  let omitted = false;
  const offer = (symbol: CodeSymbol, parent?: string): void => {
    const name = qualifySymbolName(symbol.name, parent, file.language, symbol.kind);
    candidates.push({ line: `  - ${name} (${symbol.kind})`, similarity: matchScore(name.toLowerCase(), missedParts) });
    if (symbol.children?.length) groups.push({ symbols: symbol.children, parent: name, index: 0 });
  };
  // Bound traversal separately from the byte budget so roots that still fit
  // do not disappear merely to reserve visits for their qualified children.
  const maxVisits = 512;
  const reservedChildVisits = Math.min(64, file.symbols.slice(0, maxVisits)
    .reduce((count, symbol) => count + (symbol.children?.length ?? 0), 0));
  // A large early class must not bury a later top-level entry point.
  for (const symbol of file.symbols) {
    if (candidates.length >= maxVisits - reservedChildVisits) { omitted = true; break; }
    offer(symbol);
  }
  // Round-robin owner groups keeps qualified suggestions from multiple roots.
  while (groups.length && candidates.length < maxVisits) {
    const group = groups.shift()!;
    offer(group.symbols[group.index++], group.parent);
    if (group.index < group.symbols.length) groups.push(group);
  }
  if (groups.length) omitted = true;
  // A stable sort, so equally similar names keep the traversal order above.
  candidates.sort((a, b) => b.similarity - a.similarity);
  const available: string[] = [];
  let bytes = 0;
  for (const { line } of candidates) {
    const size = Buffer.byteLength(line) + (available.length ? 1 : 0);
    if (bytes + size <= byteBudget) { available.push(line); bytes += size; }
    else omitted = true;
  }
  if (omitted) available.push(marker);
  return available.join("\n");
}

/** Why an outline is empty, so the caller knows whether reading the file will help. */
export function explainNoSymbols(file: FoldedFile, content: string, shownPath: string): string {
  if (!content.trim()) return `${shownPath} is empty.`;
  if (!resolveGrammarPath(file.language)) {
    return `Could not parse ${shownPath}. Its language is not supported here; read the file instead.`;
  }
  return `No functions, classes or types found in ${shownPath} (${file.language}, ${file.totalLines} lines). `
    + 'Top-level statements and plain values are not listed; read the file instead.';
}

/** Query relevance shared by smart_search and the unfold hints: exact 10, substring 5, in-order subsequence 1, per part. */
export function matchScore(text: string, queryParts: string[]): number {
  let score = 0;
  for (const part of queryParts) {
    if (text === part) {
      score += 10;
    } else if (text.includes(part)) {
      score += 5;
    } else {
      let ti = 0;
      let matched = 0;
      for (const ch of part) {
        const idx = text.indexOf(ch, ti);
        if (idx !== -1) {
          matched++;
          ti = idx + 1;
        }
      }
      if (matched === part.length) {
        score += 1;
      }
    }
  }
  return score;
}

/**
 * A function declared inside another one is its sibling in the outline. Move it
 * to the end of the file's symbols, inside a copy of its owner, so a lookup
 * finds any member or top-level function of its name first.
 */
function moveLocalFunctionsLast(symbols: CodeSymbol[], ranges: Map<CodeSymbol, RawCapture>): void {
  const detach = (siblings: CodeSymbol[]): CodeSymbol[] => {
    const locals: CodeSymbol[] = [];
    const isLocal = new Set<CodeSymbol>();
    let enclosing: RawCapture | undefined;
    for (const sym of [...siblings].sort((a, b) => a.lineStart - b.lineStart)) {
      const inner = sym.children ? detach(sym.children) : [];
      if (inner.length) locals.push({ ...sym, children: inner });
      if (!["function", "method", "getter", "setter"].includes(sym.kind)) continue;
      const range = ranges.get(sym)!;
      if (enclosing && rangeContains(enclosing, range)) {
        locals.push(sym);
        isLocal.add(sym);
      } else enclosing = range;
    }
    if (isLocal.size) siblings.splice(0, siblings.length, ...siblings.filter(sym => !isLocal.has(sym)));
    return locals;
  };
  symbols.push(...detach(symbols));
}

/** An `@overload` only declares types: the function under the same name is the one to read. */
function moveOverloadsLast(symbols: CodeSymbol[], ranges: Map<CodeSymbol, RawCapture>, lines: string[]): void {
  const isOverload = (sym: CodeSymbol): boolean => {
    const range = ranges.get(sym);
    if (!range) return false;
    // Line by line: one pattern over every decorator backtracks exponentially on `# @a @b @c …`.
    for (const line of captureLines(lines, range)) {
      if (/^\s*@(?:\w+\.)*overload\s*(?:#.*)?$/.test(line)) return true;
      if (/^\s*(?:async\s+)?(?:def|class)\s/.test(line)) return false;
    }
    return false;
  };
  symbols.sort((a, b) => Number(isOverload(a)) - Number(isOverload(b)));
  for (const sym of symbols) if (sym.children) moveOverloadsLast(sym.children, ranges, lines);
}

/** Haskell writes one operator as `<>` between operands and `(<>)` elsewhere. */
function bareHaskellOperators(name: string): string {
  return name.replace(/\(\s*([^\w\s()]+)\s*\)/g, "$1");
}

export function unfoldSymbol(content: string, filePath: string, symbolName: string): string | null {
  const { file, ranges, docRows, headingBlocks } = parseFileWithRanges(content, filePath);
  if (file.language === "haskell") symbolName = bareHaskellOperators(symbolName);
  // `const api = { run: () => run() }` lists an ownerless `run`. The function of
  // that name comes first, wherever the object sits in the file.
  if (["javascript", "typescript", "tsx"].includes(file.language)) {
    file.symbols.sort((a, b) => Number(a.kind === "method") - Number(b.kind === "method"));
  }
  moveLocalFunctionsLast(file.symbols, ranges);
  if (file.language === "python") moveOverloadsLast(file.symbols, ranges, content.split("\n"));

  // A bare method name means the code, so an interface that only declares it in Go
  // or TypeScript answers after every implementation.
  let skipInterfaces = ["go", "typescript", "tsx"].includes(file.language);
  const isInterface = (sym: CodeSymbol): boolean => sym.kind === "interface" || (file.language === "go" && sym.kind === "type");
  const findSymbol = (symbols: CodeSymbol[], qualified: boolean, parent?: string, shortAlias: boolean | "object" | "member" = false, scopePath?: string): CodeSymbol | null => {
    for (const sym of symbols) {
      let name = shortAlias && !(shortAlias === "member" && sym.children) ? sym.shortName ?? sym.name : sym.name;
      if (file.language === "haskell") name = bareHaskellOperators(name);
      if (shortAlias === true && (sym.kind === "getter" || sym.kind === "setter")) name = name.slice(4);
      if (shortAlias === true && (file.language === "swift" || file.language === "scala")
        && sym.kind === "method" && name.startsWith("requirement ")) name = name.slice("requirement ".length);
      const qualifiedName = qualifySymbolName(name, parent, file.language, sym.kind);
      if (scopePath ? qualifiedName.replaceAll("::", ".") === scopePath : (qualified ? qualifiedName : name) === symbolName) return sym;
      if (sym.children && (qualified || !skipInterfaces || !isInterface(sym))) {
        const found = findSymbol(sym.children, qualified, qualifiedName, shortAlias, scopePath);
        if (found) return found;
      }
    }
    return null;
  };

  // `Store.reset` for what the outline lists as `app::db.Store.reset`: an owner is
  // often named without the namespace or module around it. A CSS name starts with
  // a dot of its own, and a Markdown heading has no owner.
  const findNestedOwner = (symbols: CodeSymbol[], parent?: string): CodeSymbol | null => {
    if (["css", "scss", "markdown"].includes(file.language)) return null;
    const suffix = `.${symbolName.replaceAll("::", ".")}`;
    for (const sym of symbols) {
      const names = [sym.name, sym.shortName ?? sym.name].map(name => qualifySymbolName(name, parent, file.language, sym.kind));
      if (names.some(name => name.replaceAll("::", ".").endsWith(suffix))) return sym;
      const found = sym.children && findNestedOwner(sym.children, names[0]);
      if (found) return found;
    }
    return null;
  };

  // A C++ class declares `void draw();` and the file can define `Widget::draw`
  // further down. The outline lists both, and each unfolds by the name listed there;
  // a shorter name means the code, so there the definition comes first.
  const findCppDefinition = (declaration: CodeSymbol): CodeSymbol | undefined => {
    const listed: Array<[CodeSymbol, string]> = [];
    const list = (symbols: CodeSymbol[], parent?: string): void => {
      for (const sym of symbols) {
        const name = qualifySymbolName(sym.name, parent, file.language, sym.kind);
        listed.push([sym, name]);
        if (sym.children) list(sym.children, name);
      }
    };
    list(file.symbols);
    const declared = listed.find(([sym]) => sym === declaration)?.[1];
    if (declared === symbolName) return undefined;
    return listed.find(([sym, name]) => name.replaceAll("::", ".") === declared?.replaceAll("::", ".")
      && sym.kind === "function" && !sym.signature.endsWith(";"))?.[0];
  };

  // Go methods are named with their receiver (`Local.Reset`), so a bare method
  // name still unfolds the first method with that leaf, as in other languages.
  const scopePath = symbolName.includes("::") ? symbolName.replaceAll("::", ".") : undefined;
  let symbol = findSymbol(file.symbols, true) ?? findSymbol(file.symbols, false)
    // An overloaded member by its bare name, its owner as listed: `Color.mix` is
    // the class's and `object Color.mix` the companion's, whichever comes first.
    ?? findSymbol(file.symbols, true, undefined, "member")
    // A Scala object listed as `object Color` still answers for `Color`. Try that
    // before the aliases below, where a trait's requirement would come first.
    ?? findSymbol(file.symbols, true, undefined, "object")
    // Keep short accessor/requirement lookups after trying concrete methods
    // and the distinct identities returned by outlines and search.
    ?? findSymbol(file.symbols, true, undefined, true) ?? findSymbol(file.symbols, false, undefined, true)
    ?? file.symbols.find(sym => file.language === "go" && sym.kind === "method" && sym.name.slice(sym.name.lastIndexOf(".") + 1) === symbolName)
    ?? (skipInterfaces ? (skipInterfaces = false, findSymbol(file.symbols, false)) : null)
    // Rust, PHP, C++ and Ruby write `Store::fetch` for what the outline lists as `Store.fetch`.
    ?? (scopePath ? findSymbol(file.symbols, true, undefined, false, scopePath) ?? findSymbol(file.symbols, true, undefined, true, scopePath) : null)
    ?? findNestedOwner(file.symbols);
  if (!symbol) return null;
  if (file.language === "cpp" && symbol.signature.endsWith(";")) symbol = findCppDefinition(symbol) ?? symbol;

  const lines = content.split("\n");

  if (file.language === "markdown" && symbol.kind === "section") {
    const hashMatch = symbol.signature.match(/^(#{1,6})\s/);
    const level = hashMatch ? hashMatch[1].length : 1;
    const start = symbol.lineStart;

    // A heading in a quote or list item ends inside that block. Its level
    // cannot close an outer section, even when both headings are H1.
    const blocks = indexExportRanges(headingBlocks ?? []);
    let end = lines.length - 1;
    for (const block of blocks.containing(ranges.get(symbol)!)) {
      // A nested block can end after the enclosing quote's prefix on the next line.
      const endsOnText = block.endCol > 0 && block.endCol === Buffer.byteLength(lines[block.endRow]);
      end = Math.min(end, endsOnText ? block.endRow : block.endRow - 1);
    }
    for (const sym of file.symbols) {
      if (sym.kind === "section" && sym.lineStart > start && sym.lineStart <= end) {
        const otherHashMatch = sym.signature.match(/^(#{1,6})\s/);
        const otherLevel = otherHashMatch ? otherHashMatch[1].length : 1;
        if (otherLevel <= level && !blocks.containing(ranges.get(sym)!).some(block => block.startRow > start)) {
          end = sym.lineStart - 1;
          break;
        }
      }
    }

    if (end < lines.length - 1) {
      while (end > start && lines[end].trim() === "") end--;
    }
    const extracted = lines.slice(start, end + 1).join("\n");
    return `<!-- 📍 ${filePath} L${start + 1}-${end + 1} -->\n${extracted}`;
  }

  const extract = (range: RawCapture, includeComments: boolean): string => {
    let start = range.startRow;
    let startCol = range.startCol;
    // Indentation and preceding comments belong to a declaration only when
    // another declaration does not precede it on the same line.
    if (!Buffer.from(lines[start]).subarray(0, startCol).toString().trim()) {
      startCol = 0;
      // As in findCommentAbove, every line inside a /* ... */ block is comment
      // text, whatever it starts with. A block opened after code on the same
      // line ends the scan below that line, so the code stays out.
      let inBlockComment = false;
      if (includeComments) for (let i = start - 1; i >= 0; i--) {
        const trimmed = lines[i].trim();
        if (inBlockComment) {
          if (!trimmed.startsWith("/*") && !trimmed.startsWith("*") && trimmed.includes("/*")) break;
          start = i;
          if (trimmed.startsWith("/*")) inBlockComment = false;
          continue;
        }
        const block = docRows.get(i);
        if (block?.isDeclaration) break;
        if (block) {
          start = i = block.startRow;
          continue;
        }
        // The Kotlin grammar can leave annotations outside the declaration.
        if (trimmed === "" || isBlockCommentEnd(trimmed) || trimmed.startsWith("/**") ||
            trimmed.startsWith("///") || trimmed.startsWith("//") ||
            isHashComment(trimmed, i, file.language) || isDashComment(trimmed, file.language) ||
            isOneLineBlockComment(trimmed) ||
            ((DECORATOR_LANGUAGES.has(file.language) || file.language === "kotlin") && trimmed.startsWith("@"))) {
          start = i;
          if (trimmed.endsWith("*/") && !trimmed.startsWith("/*") &&
              !trimmed.startsWith("//") && !trimmed.startsWith("#") && !isDashComment(trimmed, file.language)) inBlockComment = true;
        } else break;
      }
    }
    const captured = captureLines(lines, { ...range, startRow: start, startCol });
    let end = range.endRow;
    if (range.endCol === 0 && end > range.startRow) { captured.pop(); end--; }
    return `// 📍 ${filePath} L${start + 1}-${end + 1}\n${captured.join("\n")}`;
  };

  if (symbol.unfoldRanges) {
    return symbol.unfoldRanges.map(range => extract({ tag: "unfold", startRow: range.lineStart,
      startCol: range.columnStart, endRow: range.lineEnd, endCol: range.columnEnd }, false)).join("\n");
  }
  return extract(ranges.get(symbol)!, true);
}
