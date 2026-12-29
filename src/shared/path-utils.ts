
export function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '').replace(/^\.\//, '');
}

export function isDirectChild(filePath: string, folderPath: string): boolean {
  let normFile = normalizePath(filePath);
  let normFolder = normalizePath(folderPath);

  // Check for a UNC share before normalization collapses its leading backslashes.
  const drive = /^[A-Za-z]:(?:\/|$)/;
  const unc = /^\\\\[^\\/]+[\\/][^\\/]+/;
  if (drive.test(normFile) || drive.test(normFolder) || unc.test(filePath) || unc.test(folderPath)) {
    normFile = normFile.toLowerCase();
    normFolder = normFolder.toLowerCase();
  }

  if (normFile.startsWith(normFolder + '/')) {
    const remainder = normFile.slice(normFolder.length + 1);
    return !remainder.includes('/');
  }

  const folderSegments = normFolder.split('/');
  const fileSegments = normFile.split('/');

  if (fileSegments.length < 2) {
    return normFolder === '' || normFolder === '.';
  }

  const fileDir = fileSegments.slice(0, -1).join('/'); 
  const fileName = fileSegments[fileSegments.length - 1]; 

  // Tool evidence may be absolute while the caller names a project-relative folder.
  const absolutePath = /^([A-Za-z]:)?\//;
  if (!absolutePath.test(normFolder) && absolutePath.test(normFile)
      && normFolder !== '' && fileDir.endsWith('/' + normFolder)) {
    return fileName !== '';
  }

  // Trailing-part matching below is only for an absolute folder against a
  // project-relative stored path. A relative folder must match exactly:
  // src/button.ts is not a child of packages/widget/src.
  if (!absolutePath.test(normFolder)) {
    return false;
  }

  if (normFolder.endsWith('/' + fileDir) || normFolder === fileDir) {
    return !fileName.includes('/');
  }

  for (let i = 0; i < folderSegments.length; i++) {
    const folderSuffix = folderSegments.slice(i).join('/');
    if (folderSuffix === fileDir) {
      return true;
    }
  }

  return false;
}
