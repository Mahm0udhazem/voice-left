// The product name and the two button labels live in brand/brand.json and
// nothing else in the code spells them out. Change that file, rebuild, and the
// manifest, the store listing and the in-video button all follow.
let cached = null;
export async function getBrand() {
  if (!cached) cached = await (await fetch(chrome.runtime.getURL('brand.json'))).json();
  return cached;
}
