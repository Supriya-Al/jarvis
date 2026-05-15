const fs = require('fs');
const path = require('path');
const p = path.join(__dirname, '..', 'public', 'index.html');
let s = fs.readFileSync(p, 'utf8');
if (s.includes('id="vo-confirm"')) {
  console.log('already patched');
  process.exit(0);
}
const x = '</' + 'motion' + '>';
const x2 = x.replace('motion', 'div');
const search = [
  '    <div id="vo-status">CLICK ORB TO SPEAK' + x2,
  '',
  '    <div class="vo-transcript-wrap" id="vo-transcript">' + x2
].join('\n');
const replace = [
  '    <div id="vo-status">CLICK ORB TO SPEAK' + x2,
  '',
  '    <div id="vo-debug-log">' + x2,
  '    <div id="vo-confirm" class="vo-confirm">',
  '      <div class="vo-confirm-lbl">VERIFY WHAT I HEARD (edit if wrong — especially email addresses)' + x2,
  '      <div class="vo-confirm-raw" id="vo-confirm-raw">' + x2,
  '      <input type="text" class="vo-confirm-edit" id="vo-confirm-edit" autocomplete="off" spellcheck="false" />',
  '      <div class="vo-confirm-actions">',
  '        <button type="button" class="vo-btn mic" id="vo-confirm-send">✓ SEND TO J.A.R.V.I.S.</button>',
  '        <button type="button" class="vo-btn stop-spk" id="vo-confirm-retry">↻ RE-LISTEN</button>',
  '      ' + x2,
  '    ' + x2,
  '    <motion>',
  '    <div class="vo-transcript-wrap" id="vo-transcript">' + x2
].join('\n').replace('    <motion>\n', '');
if (!s.includes(search)) {
  console.error('search block not found');
  process.exit(1);
}
fs.writeFileSync(p, s.replace(search, replace));
console.log('patched OK');
