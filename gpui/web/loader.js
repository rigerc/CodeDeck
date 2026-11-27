const status = document.getElementById('status');
async function font(name) {
  const r = await fetch('/gpui/fonts/' + name, { credentials: 'same-origin' });
  if (!r.ok) throw new Error(`Font ${name}: HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}
try {
  const [module, system, ui, mono] = await Promise.all([
    import('/gpui/wasm/codedeck_gpui.js'),
    font('IBMPlexSans-Regular.ttf'), font('Inter-Regular.ttf'), font('JetBrainsMono-Regular.ttf'),
  ]);
  await module.default();
  module.run(location.origin, system, ui, mono);
  status.textContent = 'GPUI graphics starting. If the interface does not appear, use the compatibility frontend.';
  // The WASM entry point schedules graphics initialization asynchronously. Canvas existence
  // is not proof of a first rendered frame; keep the fallback navigation accessible.
  const timer = setInterval(() => {
    const canvas = document.querySelector('canvas');
    if (canvas && canvas.width && canvas.height) { status.hidden = true; clearInterval(timer); }
  }, 250);
  setTimeout(() => clearInterval(timer), 30000);
} catch (error) {
  console.error(error);
  status.textContent = `GPUI startup failed: ${error.message}. Use the compatibility frontend.`;
}
