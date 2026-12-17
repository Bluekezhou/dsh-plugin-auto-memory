import {readFileSync,writeFileSync} from 'node:fs';
const file = path => new URL(path,import.meta.url);
const read = path => readFileSync(file(path),'utf8');
const modules = ['center','library','workspaces','policy','reflection','feedback','transfer','evaluation','diagnostics'];
const code = modules.map(name => `// ui/${name}.js\n${read(`ui/${name}.js`).trimEnd()}`).join('\n\n');
const marker = '    // BEGIN memory center (generated: node build-client.mjs)';
const end = '    // END memory center';
const input = read('client.js');
const start = input.indexOf(marker), stop = input.indexOf(end);
if (start < 0 || stop <= start) throw Error('Missing client build markers');
const result = input.slice(0,start) + marker + '\n' + code.split('\n').map(l=>l?'    '+l.trimEnd():'').join('\n') + '\n' + input.slice(stop);
if (process.argv.includes('--check')) {
  if (result !== input) throw Error('Rebuild client.js using node build-client.mjs');
} else writeFileSync(file('client.js'),result);
