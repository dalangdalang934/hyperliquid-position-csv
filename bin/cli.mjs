#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { fetchHyperliquidUserFills, groupPositionCycles, cyclesToCsv } from '../src/index.mjs';

const args = process.argv.slice(2);
if (!args.length || args.includes('--help') || args.includes('-h')) {
  console.log(`Usage:
  hl-position-csv <0xAddress> [--out positions.csv]
  hl-position-csv --input fills.json [--out positions.csv]
`);
  process.exit(0);
}

let address = '';
let inputFile = '';
let outFile = '';

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--input') inputFile = args[++i];
  else if (args[i] === '--out') outFile = args[++i];
  else if (args[i].startsWith('0x')) address = args[i];
}

const fills = inputFile
  ? JSON.parse(readFileSync(inputFile, 'utf8'))
  : await fetchHyperliquidUserFills(address);

const cycles = groupPositionCycles(fills);
const csv = cyclesToCsv(cycles);

if (outFile) {
  writeFileSync(outFile, csv, 'utf8');
  console.error(`Wrote ${cycles.length} reconstructed position cycles to ${outFile}`);
} else {
  process.stdout.write(csv);
}
