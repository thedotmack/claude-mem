/* Single-process Office export for the packaged Linux runtime. Headless
 * soffice still requires a local IPC listener. LibreOfficeKit's stable C API
 * opens a document directly in this disposable converter process instead. */
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Stable leading members from LibreOfficeKit.h. Each table starts with its
 * byte size. Later API additions are appended and need no ABI version guess. */
typedef struct Office Office;
typedef struct Document Document;
typedef struct {
    size_t size;
    void (*destroy)(Office *);
    Document *(*documentLoad)(Office *, const char *url);
} OfficeClass;
typedef struct {
    size_t size;
    void (*destroy)(Document *);
    int (*saveAs)(Document *, const char *url, const char *format, const char *options);
} DocumentClass;
struct Office { OfficeClass *api; };
struct Document { DocumentClass *api; };
typedef Office *(*KitInit)(const char *program_directory, const char *profile_url);

static void *load_kit(const char *program_directory) {
    const char *names[] = {"/libmergedlo.so", "/libsofficeapp.so"};
    for (size_t i = 0; i < sizeof(names) / sizeof(names[0]); ++i) {
        size_t length = strlen(program_directory) + strlen(names[i]) + 1;
        char *path = malloc(length);
        if (!path) return NULL;
        snprintf(path, length, "%s%s", program_directory, names[i]);
        void *library = dlopen(path, RTLD_LAZY | RTLD_GLOBAL);
        free(path);
        if (library) return library;
    }
    return NULL;
}

int main(int argc, char **argv) {
    if (argc != 5) return 1;
    void *library = load_kit(argv[1]);
    if (!library) return 1;
    KitInit init = (KitInit)dlsym(library, "libreofficekit_hook_2");
    if (!init) return 1;
    Office *office = init(argv[1], argv[2]);
    if (!office || !office->api || office->api->size < sizeof(OfficeClass)) return 1;
    Document *document = office->api->documentLoad(office, argv[3]);
    int saved = 0;
    if (document && document->api && document->api->size >= sizeof(DocumentClass)) {
        saved = document->api->saveAs(document, argv[4], "pdf", NULL);
        document->api->destroy(document);
    }
    office->api->destroy(office);
    return saved ? 0 : 1;
}
