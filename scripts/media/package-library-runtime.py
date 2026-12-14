"""Assemble a native producer from installed release inputs. No downloads."""

import argparse
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path


def run(*args):
    return subprocess.check_output([str(arg) for arg in args], text=True).strip()


def copy(src, dest):
    dest.parent.mkdir(parents=True, exist_ok=True)
    if src.is_dir():
        shutil.copytree(src, dest, ignore=lambda directory, names: [
            name for name in names if not (Path(directory) / name).exists()
        ])
    else:
        shutil.copy2(src, dest)


def executable(name):
    path = shutil.which(name)
    if not path:
        raise RuntimeError(f"Install {name} on the build runner")
    return Path(path).resolve()


def sharp(runtime, repo, target):
    modules = repo / 'node_modules'
    native = '@img/sharp-' + target
    packages = ['sharp', native]
    copied = set()
    while packages:
        name = packages.pop()
        if name in copied:
            continue
        copied.add(name)
        source = modules / name
        metadata = json.loads((source / 'package.json').read_text())
        copy(source, runtime / 'node_modules' / name)
        packages.extend(metadata.get('dependencies', {}))
        if name == native:
            packages.extend(metadata.get('optionalDependencies', {}))


def elf(path):
    if not path.is_file():
        return False
    with path.open('rb') as f:
        return f.read(4) == b'\x7fELF'


def select_linux_office_renderer(runtime):
    # Distribution builds differ in which filters their LibreOfficeKit exports
    # can open. Select once with real documents under the producer's empty PATH.
    # Some installations only support the regular headless command, while an
    # IPC-restricted host can still render through LibreOfficeKit.
    fixtures = Path(__file__).resolve().parents[2] / 'tests/media/fixtures/library'
    pages = {'sample.docx': ['Request baseline', 'Second page'], 'sample.pptx': ['Initial scope', 'Acceptance evidence']}
    for backend in ['kit', 'cli']:
        with tempfile.TemporaryDirectory() as temp:
            work = Path(temp)
            env = dict(PATH='', HOME=temp, TMPDIR=temp, XDG_CACHE_HOME=temp, XDG_CONFIG_HOME=temp,
                       LANG='C.UTF-8', SAL_USE_VCLPLUGIN='svp')
            for name, expected in pages.items():
                source = fixtures / name
                profile = (work / (name + '-profile')).as_uri()
                output = work / 'sample.pdf'
                output.unlink(missing_ok=True)
                args = (['--cmem-render', profile, source.as_uri(), output.as_uri()] if backend == 'kit' else
                        ['-env:UserInstallation=' + profile, '--headless', '--nologo', '--nodefault', '--norestore',
                         '--convert-to', 'pdf', '--outdir', temp, source])
                try:
                    result = subprocess.run([runtime / 'bin/soffice', *args], cwd=work, env=env, timeout=45)
                except subprocess.TimeoutExpired:
                    print(f'Office {backend} timed out rendering {name}', flush=True)
                    break
                if result.returncode or not output.is_file():
                    print(f'Office {backend} failed to render {name} (status {result.returncode})', flush=True)
                    break
                reader = subprocess.run([runtime / 'bin/pdftotext', '-layout', output, '-'],
                                        stdout=subprocess.PIPE, text=True, cwd=work, env=env)
                if reader.returncode or [p.strip() for p in reader.stdout.split('\f') if p.strip()] != expected:
                    print(f'Office {backend} did not preserve the pages in {name}', flush=True)
                    break
            else:
                if backend == 'cli':
                    (runtime / 'tools/library-office-render').unlink()
                    (runtime / 'tools/library-office-cli').write_text('headless\n')
                print(f'Verified Office {backend} renderer with DOCX and PPTX', flush=True)
                return
    raise RuntimeError('Packaged Office could not render the DOCX and PPTX fixtures')


def linux(runtime):
    office = executable('soffice').parent.parent
    copy(office, runtime / 'office')
    program = runtime / 'office/program'
    # Debian moves the install root and its registry outside of the app.
    # Resolve its resource links during copying and restore a relative root.
    cfg = program / 'fundamentalrc'
    cfg.write_text(re.sub(r'^BRAND_BASE_DIR=.*$', r'BRAND_BASE_DIR=${ORIGIN}/..', cfg.read_text(), flags=re.M))
    if Path('/etc/libreoffice/sofficerc').is_file():
        copy(Path('/etc/libreoffice/sofficerc'), program / 'system-sofficerc')
        cfg = program / 'sofficerc'
        cfg.write_text(cfg.read_text().replace('file:///etc/libreoffice/sofficerc', '${ORIGIN}/system-sofficerc'))

    programs = {name: executable(name) for name in ['qpdf', 'ffmpeg', 'ffprobe', 'pdftotext']}
    for name, path in programs.items():
        copy(path, runtime / 'tools' / name)

    # ldd includes the transitive closure. Also inspect Office's filter and
    # UNO plug-ins, which are dlopen'ed only after loading a document.
    inputs = [*programs.values(), *(f for f in office.rglob('*') if elf(f))]
    libraries = {}
    for binary in inputs:
        output = run('ldd', binary)
        for line in output.splitlines():
            if '=> not found' in line:
                raise RuntimeError(f'{binary}: {line}')
            match = re.match(r'\s*(\S+) => (/.*?) \(0x', line)
            if not match:
                continue
            soname, location = match.groups()
            path = Path(location).resolve()
            # The target supplies the base OS glibc and kernel ABI.
            if path.is_relative_to(office) or re.fullmatch(
                r'lib(c|m|pthread|dl|rt|resolv|util|anl|nss_(files|dns))\.so\.\d+', soname
            ):
                continue
            if soname in libraries and libraries[soname] != path:
                raise RuntimeError(f'Conflicting {soname} libraries in {binary}')
            libraries[soname] = path
    for soname, path in libraries.items():
        copy(path, runtime / 'lib' / soname)

    # Use only the bundled font set when rendering headlessly.
    fonts = next(p for p in map(Path, ['/usr/share/fonts/truetype/liberation2', '/usr/share/fonts/truetype/liberation']) if p.is_dir())
    copy(fonts, runtime / 'fonts')
    aliases = {
        'Liberation Sans': ['Calibri', 'Arial', 'Aptos', 'sans-serif'],
        'Liberation Serif': ['Cambria', 'Times New Roman', 'serif'],
        'Liberation Mono': ['Courier New', 'monospace'],
    }
    substitutions = ''.join(f'<alias binding="strong"><family>{family}</family>'
                            f'<prefer><family>{replacement}</family></prefer></alias>'
                            for replacement, families in aliases.items() for family in families)
    (runtime / 'fonts.conf').write_text('<fontconfig><dir prefix="relative">fonts</dir>'
                                       '<cachedir prefix="xdg">fontconfig</cachedir>' + substitutions + '</fontconfig>')

    subprocess.run(['cc', '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror',
                    Path(__file__).with_name('library-office-render.c'), '-ldl', '-o',
                    runtime / 'tools/library-office-render'], check=True)
    for name in [*programs, 'soffice']:
        dest = runtime / 'bin' / name
        dest.parent.mkdir(exist_ok=True)
        # Avoid PATH utilities. On POSIX the absolute command passed by the
        # producer supplies the installation root even when cwd is scratch.
        target = 'office/program/oosplash' if name == 'soffice' else 'tools/' + name
        render = ('if [ "$1" = "--cmem-render" ]; then\n  shift\n'
                  '  exec "$root/tools/library-office-render" "$root/office/program" "$@"\nfi\n') if name == 'soffice' else ''
        library_path = '$root/office/program:$root/lib' if name == 'soffice' else '$root/lib'
        dest.write_text(f'#!/bin/sh\nroot=${{0%/bin/*}}\nexport LD_LIBRARY_PATH="{library_path}"\n'
                        'export FONTCONFIG_FILE="$root/fonts.conf"\n' + render + f'exec "$root/{target}" "$@"\n')
        dest.chmod(0o755)
    select_linux_office_renderer(runtime)

    # Preserve the OS packages' copyright and licence files together with
    # their versions, including the dynamically loaded libraries.
    paths = [*libraries.values(), *programs.values(), *office.glob('program/lib*'), *fonts.glob('*.ttf')]
    docs = Path('/usr/share/doc')
    owners = set()
    for n in range(0, len(paths), 100):
        found = subprocess.run(['dpkg-query', '-S', *map(str, paths[n:n + 100])], capture_output=True, text=True)
        owners.update(s.split(':', 1)[0] for s in found.stdout.splitlines())
    owners.update(p.name for p in docs.glob('libreoffice*') if (p / 'copyright').is_file())
    for name in sorted(owners):
        notice = docs / name / 'copyright'
        if notice.is_file():
            copy(notice, runtime / 'licenses' / (name + '.txt'))
    (runtime / 'packages.txt').write_text(run('dpkg-query', '-W', '-f=${Package} ${Version}\n', *sorted(owners)) + '\n')


def mac(runtime):
    conda = os.environ.get('CMEM_PACKAGE_CONDA_PREFIX')
    prefix = Path(conda or run('brew', '--prefix')).resolve(strict=True)
    # A signed framework relies on its Versions/Current and Resources links.
    # npm omits symlinks; keep the original signed bundle in a regular tar file
    # until the explicit installer can expand it in its private staging tree.
    app = Path('/Applications/LibreOffice.app')
    subprocess.run(['/usr/bin/codesign', '--verify', '--deep', app], check=True)
    subprocess.run(['/usr/bin/tar', '-cf', runtime / 'LibreOffice.app.tar', '-C', app.parent, app.name], check=True)
    queue = [((prefix / 'bin' / name).resolve(strict=True), runtime / 'bin' / name)
             for name in ['qpdf', 'ffmpeg', 'ffprobe', 'pdftotext']]
    installed = {}
    while queue:
        source, dest = queue.pop()
        if dest in installed:
            if installed[dest] != source:
                raise RuntimeError(f'Conflicting {dest.name} libraries')
            continue
        installed[dest] = source
        copy(source, dest)
        dest.chmod(0o755)
        edits = []

        def expand(path):
            return Path(path.replace('@loader_path', str(source.parent)).replace('@executable_path', str(prefix / 'bin')))

        dependencies = run('otool', '-L', source)
        rpaths = (re.findall(r'cmd LC_RPATH\s+cmdsize \d+\s+path (.+?) \(offset', run('otool', '-l', source))
                  if '@rpath/' in dependencies else [])
        for line in dependencies.splitlines()[1:]:
            dep = line.strip().split(' (compatibility version')[0]
            if dep.startswith(('/usr/lib/', '/System/Library/')):
                continue
            original = expand(dep)
            if original == source or (original.exists() and original.resolve() == source):
                continue
            if dep.startswith('@rpath/'):
                suffix = dep[len('@rpath/'):]
                options = [expand(r) / suffix for r in rpaths] + [source.parent / suffix, prefix / 'lib' / suffix]
                original = next((p for p in options if p.is_file()), original)
            if not original.is_file() or not original.resolve().is_relative_to(prefix):
                raise RuntimeError(f'Unresolved dependency {source}: {dep}')
            if original.resolve() == source:
                continue
            target = runtime / 'lib' / original.name
            edits += ['-change', dep, '@loader_path/' + os.path.relpath(target, dest.parent)]
            queue.append((original.resolve(), target))
        if dest.parent.name == 'lib':
            edits += ['-id', '@loader_path/' + dest.name]
        if edits:
            subprocess.run(['install_name_tool', *edits, dest], check=True)
        subprocess.run(['codesign', '--force', '--sign', '-', dest], check=True)
    if conda:
        copy(prefix / 'share/poppler', runtime / 'share/poppler')
        sources = runtime / 'sources/pdftotext'
        copy(prefix / 'share/pdftotext-source.tar.xz', sources / 'poppler.tar.xz')
        for name in ['pdftotext-macos-data.patch', 'install-macos-intel-inputs.sh']:
            copy(Path(__file__).with_name(name), sources / name)
        copied = {path.relative_to(prefix).as_posix() for path in installed.values()}
        packages = []
        for manifest in sorted((prefix / 'conda-meta').glob('*.json')):
            record = json.loads(manifest.read_text())
            if record['name'] != 'poppler-data' and copied.isdisjoint(record['files']):
                continue
            info = Path(record['link']['source']) / 'info'
            if not info.is_dir():
                raise RuntimeError(f'Missing conda package metadata and licenses for {record["name"]}: {info}')
            licenses = info / 'licenses'
            if record['name'] in ('qpdf', 'poppler', 'poppler-data', 'ffmpeg') and not licenses.is_dir():
                raise RuntimeError(f'Missing conda license files for {record["name"]}: {licenses}')
            if licenses.is_dir():
                copy(licenses, runtime / 'licenses' / record['name'])
            packages.append(f"{record['name']} {record['version']} {record['build']} {record.get('license', '')} {record['url']} {record['sha256']}")
        (runtime / 'packages.txt').write_text('\n'.join(packages) + '\n')
        return
    cellar = Path(run('brew', '--cellar'))
    formulae = {p.relative_to(cellar).parts[:2] for p in installed.values() if p.is_relative_to(cellar)}
    for name, version in formulae:
        for path in (cellar / name / version).iterdir():
            if re.match('(?i)^(license|copying|notice|copyright)', path.name):
                copy(path, runtime / 'licenses' / name / path.name)
    (runtime / 'packages.txt').write_text(''.join(f'{n} {v}\n' for n, v in sorted(formulae)))


def windows_poppler_data(reader):
    prefix = reader.parent.parent
    candidates = [prefix / 'share/poppler']
    # The Windows release places Library/bin and share/poppler under one root.
    if prefix.name.lower() == 'library':
        candidates.append(prefix.parent / 'share/poppler')
    if fallback := os.environ.get('CMEM_PACKAGE_POPPLER_DATA'):
        candidates.append(Path(fallback))
    required = ['cMap/Adobe-Japan1/90ms-RKSJ-H', 'cidToUnicode/Adobe-Japan1']
    for path in candidates:
        files = [path / name for name in required]
        if all(file.is_file() and file.stat().st_size > 0 for file in files):
            return path
    return None


def windows(runtime):
    # Explicit paths select upstream distributions instead of Chocolatey or
    # WinGet launcher shims, which resolve back to the builder's installation.
    office = Path(os.environ.get('ProgramFiles', 'C:/Program Files')) / 'LibreOffice'
    for name in ['qpdf', 'ffmpeg', 'ffprobe', 'pdftotext']:
        src = Path(os.environ.get('CMEM_PACKAGE_' + name.upper(), '') or executable(name)).resolve()
        # The Windows release uses conda-forge's windows-data.patch. Its DLL
        # removes both Library and bin before appending share/poppler.
        binary_dir = runtime / 'poppler/Library/bin' if name == 'pdftotext' else runtime / 'bin'
        if name == 'pdftotext':
            resources = windows_poppler_data(src)
            if resources is None:
                raise RuntimeError(f'Missing Poppler character maps for {src}. Set CMEM_PACKAGE_POPPLER_DATA to the poppler-data directory.')
            # The upstream data archive includes COPYING, COPYING.adobe and COPYING.gpl2.
            copy(resources, runtime / 'poppler/share/poppler')
        copy(src, binary_dir / (name + '.exe'))
        for dll in src.parent.glob('*.dll'):
            dest = binary_dir / dll.name
            if dest.exists() and dest.read_bytes() != dll.read_bytes():
                raise RuntimeError(f'Conflicting {dll.name} libraries')
            if not dest.exists():
                copy(dll, dest)
        for folder in [src.parent, src.parent.parent]:
            for path in folder.iterdir():
                if re.match('(?i)^(license|copying|notice|copyright)', path.name):
                    dest = runtime / 'licenses' / name / path.name
                    if not dest.exists():
                        copy(path, dest)
    copy(office, runtime / 'office')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument('directory', type=Path, nargs='?', help='new library-runtime output directory')
    action.add_argument('--find-windows-poppler-data', type=Path, metavar='PDFTOTEXT',
                        help='print the complete encoding data directory for a Windows pdftotext.exe, if installed')
    opts = parser.parse_args()
    if opts.find_windows_poppler_data:
        print(windows_poppler_data(opts.find_windows_poppler_data) or '')
        return
    repo = Path(__file__).resolve().parents[2]
    platform, arch = run('node', '-p', 'process.platform+" "+process.arch').split()
    target = f'{platform}-{arch}'
    if target == 'darwin-x64' and not os.environ.get('CMEM_PACKAGE_CONDA_PREFIX'):
        raise RuntimeError('Intel macOS packaging requires CMEM_PACKAGE_CONDA_PREFIX from scripts/media/install-macos-intel-inputs.sh')
    build = {'linux': linux, 'darwin': mac, 'win32': windows}[platform]
    dest = opts.directory.resolve()
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        raise ValueError(f'Output already exists: {dest}')
    with tempfile.TemporaryDirectory(dir=dest.parent) as work:
        runtime = Path(work) / 'library-runtime'
        runtime.mkdir()
        build(runtime)
        if platform == 'win32' or target == 'darwin-x64':
            reader = runtime / ('poppler/Library/bin/pdftotext.exe' if platform == 'win32' else 'bin/pdftotext')
            probe = repo / 'plugin/library-cmap-probe.pdf'
            extraction = subprocess.run([reader, '-enc', 'UTF-8', '-layout', probe, '-'],
                                        capture_output=True, timeout=10, cwd=work,
                                        env={**os.environ, 'PATH': ''})
            if extraction.returncode or extraction.stdout.strip() != '日本語'.encode() or extraction.stderr:
                raise RuntimeError(f'Packaged Poppler character-map probe failed (exit {extraction.returncode}): '
                                   f'{extraction.stdout!r} {extraction.stderr!r}')
        sharp(runtime, repo, target)
        runtime.rename(dest)
    print(f'Packaged {target} Library runtime at {dest}')


if __name__ == '__main__':
    main()
