// app-drive.mjs steps: the skin's MilkDrop window (Ctrl+Shift+K) in the real app. Frames reach it
// and move, a click switches the preset and Shift+click goes back, the window closes again.
//   node tests/harness/app-drive.mjs <skin> <out-dir> tests/harness/drive/milkdrop-window.mjs
// MD_WINDOW: a regex for the window's title (default: visualizer / AVS / MilkDrop windows).
const REGION = `(() => { for (const e of document.querySelectorAll('[data-milkdrop]')) { const r = e.getBoundingClientRect(); if (r.width > 4 && r.height > 4) return [r.x, r.y, r.width, r.height]; } return null; })()`;
const WINDOW = new RegExp(process.env.MD_WINDOW ?? "visuali|avs|milkdrop", "i");
export default async (t) => {
  const main = await t.page(/renderer\/index\.html/);
  const skin = await t.page(/^skin:\/\/.*index\.html/);
  await t.sleep(4000);
  await t.key(skin, 'k', 2 | 8);
  await t.sleep(3000);
  for (const x of await t.targets()) if (x.type === 'page') console.log('window:', x.title);
  const vis = await t.page(WINDOW, 5000);
  const rect = await vis.evaluate(REGION);
  t.check('Ctrl+Shift+K opens a window with a MilkDrop region', !!rect, JSON.stringify(rect));
  const a = await t.stats(vis, rect);
  await t.sleep(500);
  const b = await t.stats(vis, rect);
  t.check("MilkDrop frames reach the region", Math.max(a.lit, b.lit) > 0.05, `${a.lit}, ${b.lit} lit`);
  t.check('the picture moves', a.sum !== b.sum);
  await t.shot(vis, 'milkdrop.png');
  const p0 = await main.evaluate("localStorage.getItem('milkdrop.preset')");
  const [x, y, w, h] = rect;
  await t.click(vis, x + w / 2, y + h / 2);
  await t.sleep(800);
  const p1 = await main.evaluate("localStorage.getItem('milkdrop.preset')");
  t.check('a click switches the preset', p1 && p1 !== p0, `${p0} → ${p1}`);
  await t.click(vis, x + w / 2, y + h / 2, 8);
  await t.sleep(800);
  const p2 = await main.evaluate("localStorage.getItem('milkdrop.preset')");
  t.check('Shift+click goes back', p2 === p0, p2);
  await t.sleep(2500);
  await t.shot(vis, 'milkdrop-2.png');
  const fps = await main.evaluate(`new Promise((r) => { let n = 0; const s = performance.now(); const f = () => { n++; if (performance.now() - s < 2000) requestAnimationFrame(f); else r(n / 2); }; requestAnimationFrame(f); })`);
  console.log('player page frame rate with MilkDrop:', fps);
  await t.key(skin, 'k', 2 | 8);
  await t.sleep(1500);
  const still = (await t.targets()).filter((x) => x.type === 'page' && WINDOW.test(x.title));
  console.log('vis windows after closing:', still.length);
};
