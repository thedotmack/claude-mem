import { TAG_NAMES, stripMemoryTags } from '../../utils/tag-stripping.js';

// Layout extraction may put a page/line break inside a private block or even
// its delimiter. A lone marker also makes the inspection indeterminate.
const marker=new RegExp('</?(?:'+TAG_NAMES.join('|')+')(?![A-Za-z0-9_-])','iu');
export function containsPrivateMarker(parts:readonly string[]):boolean {
  const text=parts.join('\n');
  return marker.test(text.replace(/\s+/gu,'')) || marker.test(text);
}

export function privateInspectionText(parts:readonly string[]):boolean {
  const text=parts.join('\n');
  return containsPrivateMarker(parts) || stripMemoryTags(text)!==text.trim();
}
