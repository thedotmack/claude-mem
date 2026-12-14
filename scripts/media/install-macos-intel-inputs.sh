#!/bin/bash
# Provision release inputs only. Installed clients run the packaged binaries.
set -euo pipefail
[[ "$(uname -sm)" == "Darwin x86_64" ]]
cd "$RUNNER_TEMP"
fetch() {
  curl --fail --location --retry 3 --output "$2" "$1"
  echo "$3  $2" | shasum -a 256 --check
}

# The release lists the SHA-256 for the Intel shell installer. Conda verifies
# package archives against conda-forge's repodata as it installs them.
fetch https://github.com/conda-forge/miniforge/releases/download/26.9.4-2/Miniforge3-26.9.4-2-MacOSX-x86_64.sh \
  miniforge.sh 30e82ce68875fc50b917a3a541ea0516272866584187f7ea980ce8eaf715807d
bash miniforge.sh -b -p "$RUNNER_TEMP/miniforge"
prefix="$RUNNER_TEMP/intel-media"
"$RUNNER_TEMP/miniforge/bin/conda" create --yes --prefix "$prefix" --override-channels -c conda-forge \
  'qpdf=12.4.2' 'ffmpeg=9.1.0=gpl_*' 'poppler=26.12.0' 'poppler-data=0.4.12' 'clangxx=22.1.8=default_cfg_*'

# Unix pdftotext defaults to a compile-time data directory. Build only its
# command-line frontend against the matching binary library and headers.
# Poppler's own config controls public API features including color management.
fetch https://poppler.freedesktop.org/poppler-26.12.0.tar.xz poppler.tar.xz \
  1c15f3b4ce790e30bc3c4d32d98efb068a4d48701820ea377d257ced083be024
tar -xf poppler.tar.xz
cd poppler-26.12.0
git apply "$GITHUB_WORKSPACE/scripts/media/pdftotext-macos-data.patch"
ln -s "$prefix/include/poppler/poppler-config.h" config.h
# Match conda-forge's osx-64 Poppler build (Clang 22, macOS 11 target).
# Its clangxx package supplies bin/clang++ without an activation-time CXX.
"$RUNNER_TEMP/miniforge/bin/conda" run --no-capture-output --prefix "$prefix" "$prefix/bin/clang++" \
  -isysroot "$(/usr/bin/xcrun --sdk macosx --show-sdk-path)" -mmacosx-version-min=11.0 \
  -std=c++23 -D_LIBCPP_DISABLE_AVAILABILITY -DPACKAGE_VERSION=POPPLER_VERSION \
  -I"$prefix/include/poppler" -I"$prefix/include" -I. -Ipoppler \
  utils/pdftotext.cc utils/parseargs.cc utils/printencodings.cc \
  -L"$prefix/lib" -lpoppler -Wl,-rpath,@executable_path/../lib \
  -Wl,-headerpad_max_install_names -o "$RUNNER_TEMP/pdftotext"
mv "$RUNNER_TEMP/pdftotext" "$prefix/bin/pdftotext"
mv "$RUNNER_TEMP/poppler.tar.xz" "$prefix/share/pdftotext-source.tar.xz"
echo "CMEM_PACKAGE_CONDA_PREFIX=$prefix" >> "$GITHUB_ENV"

# The cask selects the publisher's signed x86-64 DMG and checks its SHA-256.
brew install --cask libreoffice
lipo -verify_arch x86_64 /Applications/LibreOffice.app/Contents/MacOS/soffice
