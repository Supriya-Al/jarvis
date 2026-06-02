/** Clear step lines for JARVIS RPA terminal output. */
function step(num, total, title) {
  console.log(`\n━━━ Step ${num}/${total}: ${title} ━━━`);
}

function ok(msg) {
  console.log(`  ✓ ${msg}`);
}

function fail(msg) {
  console.log(`  ✗ ${msg}`);
}

function info(msg) {
  console.log(`  · ${msg}`);
}

function summaryBox(lines) {
  console.log('\n╔══ JARVIS RPA SUMMARY ══╗');
  for (const line of lines) console.log(`║ ${String(line).slice(0, 72).padEnd(72)} ║`);
  console.log('╚════════════════════════╝\n');
}

module.exports = { step, ok, fail, info, summaryBox };
