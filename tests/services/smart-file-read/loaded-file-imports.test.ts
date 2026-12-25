import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile } from '../../../src/services/smart-file-read/parser.js';

for (const [file, source, imports] of [
  ['deploy.sh', 'source ./lib.sh\n. "$DIR/env.sh"\necho source\n', ['source ./lib.sh', '. "$DIR/env.sh"']],
  ['index.php', "<?php\nrequire_once __DIR__ . '/boot.php';\n$config = include 'config.php';\nprint('require');\n", ["require_once __DIR__ . '/boot.php'", "include 'config.php'"]],
  ['init.lua', 'local json = require("json")\nrequire "setup"\nprint("require")\n', ['require("json")', 'require "setup"']],
  ['main.zig', 'const std = @import("std");\nconst size = @sizeOf(u8);\n', ['@import("std")']],
] as const) {
  test(`${file}: files loaded by the script are listed as imports`, () => {
    expect(parseFile(source, file).imports).toEqual([...imports]);
  }, 120000);
}
