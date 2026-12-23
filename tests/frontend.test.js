'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const frontendDir = path.join(__dirname, '..', 'public');

test('页面脚本引用的元素映射和 DOM 节点全部存在', () => {
  const source = fs.readFileSync(path.join(frontendDir, 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(frontendDir, 'index.html'), 'utf8');

  const definedMappings = new Set(
    [...source.matchAll(/^\s{4}([A-Za-z0-9_]+): byId\('([^']+)'\)/gm)]
      .map((match) => match[1]),
  );
  const usedMappings = new Set(
    [...source.matchAll(/elements\.([A-Za-z0-9_]+)/g)].map((match) => match[1]),
  );
  assert.deepEqual(
    [...usedMappings].filter((name) => !definedMappings.has(name)).sort(),
    [],
    'app.js 使用了未在 elements 中映射的页面元素',
  );

  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
  const mappedIds = [...source.matchAll(/byId\('([^']+)'\)/g)].map((match) => match[1]);
  assert.deepEqual(
    [...new Set(mappedIds)].filter((id) => !htmlIds.has(id)).sort(),
    [],
    'app.js 引用了 HTML 中不存在的 id',
  );
});
