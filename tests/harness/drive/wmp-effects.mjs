// app-drive.mjs steps: MilkDrop as a WMP EFFECTS effect (OrbitTest): drawing, presets, next() into
// the next effect, remembered over a reload.
//   node tests/harness/app-drive.mjs samples/OrbitTest.wmz <out-dir> tests/harness/drive/wmp-effects.mjs
const FIND_EL = `(() => { const seen = new Set(); let found = null;
  const walk = (o, d) => { if (!o || typeof o !== 'object' || seen.has(o) || d > 8 || found) return; seen.add(o);
    if (Object.prototype.hasOwnProperty.call(o, 'mdState')) { found = o; return; }
    if (o instanceof Map || o instanceof Set) { for (const v of o.values()) walk(v, d + 1); }
    if (o instanceof Node) return; for (const k of Object.keys(o)) { try { walk(o[k], d + 1); } catch {} } };
  walk(window.skinampSkin, 0); window.__fx = found; return !!found; })()`;
const STATE = `({ stored: localStorage.getItem('wmp.effect'), type: __fx.currentEffectType, md: !!__fx.md, state: __fx.mdState, presets: __fx.presetCount, title: __fx.currentPresetTitle })`;
export default async (t) => {
  const main = await t.page(/renderer\/index\.html/);
  await t.sleep(2500);
  await main.evaluate(FIND_EL);
  console.log('start', JSON.stringify(await main.evaluate(STATE)));
  await main.evaluate("__fx.currentEffectType = 'MilkDrop'");
  await t.sleep(2500);
  console.log('switched', JSON.stringify(await main.evaluate(STATE)));
  const rect = await main.evaluate(`(() => { const r = __fx.dom.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })()`);
  const a = await t.stats(main, rect); await t.sleep(400); const b = await t.stats(main, rect);
  t.check('MilkDrop draws in EFFECTS', a.lit > 0.05 && a.sum !== b.sum, `${a.lit} lit`);
  await t.shot(main, 'wmp-md.png');
  const p0 = await main.evaluate('__fx.currentPreset');
  await main.evaluate('__fx.nextPreset()');
  const p1 = await main.evaluate('[__fx.currentPreset, __fx.currentPresetTitle]');
  t.check('nextPreset goes to the next preset', p1[0] === (p0 + 1) % 100, `${p0} → ${JSON.stringify(p1)}`);
  await main.evaluate('__fx.currentPreset = 99; __fx.next()');
  t.check('next() after the last preset moves to the next effect', (await main.evaluate('__fx.currentEffectType')) === 'Bars');
  await main.evaluate("__fx.previous()");
  await t.sleep(2000);
  console.log('previous() from Bars', JSON.stringify(await main.evaluate(STATE)));
  await main.evaluate('location.reload()');
  await t.sleep(5000);
  await main.evaluate(FIND_EL);
  console.log('after reload', JSON.stringify(await main.evaluate(STATE)));
};
