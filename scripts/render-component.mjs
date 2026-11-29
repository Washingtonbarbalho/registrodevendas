import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export const renderComponent = (file, name, dependencies) => {
  const slots = [];
  let cursor = 0;
  const useState = initial => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
    return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
  };
  const useRef = value => {
    const index = cursor++;
    return slots[index] ??= { current: value };
  };
  const useEffect = (effect, deps) => {
    const index = cursor++;
    const previous = slots[index];
    if (deps && previous?.deps?.length === deps.length && deps.every((value, i) => Object.is(value, previous.deps[i]))) return;
    previous?.cleanup?.();
    slots[index] = { deps, cleanup: effect() };
  };
  const React = { Fragment: Symbol.for('react.fragment'), createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }) };
  const bindings = { React, useState, useEffect, useRef, useMemo: calculate => calculate(), ...dependencies };
  const source = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    .replace(/^import\s[\s\S]*?;\r?$/gm, '').replace(/^export /gm, '').split('const root = createRoot(')[0];
  const component = Function(...Object.keys(bindings), source + '\nreturn ' + name)(...Object.values(bindings));
  return (props = {}, ...args) => {
    cursor = 0;
    return component(props, ...args);
  };
};
export const nodes = tree => tree && typeof tree === 'object' ? [tree, ...tree.children.flatMap(nodes)] : [];
export const caption = tree => tree == null || tree === false ? '' : typeof tree === 'object' ? tree.children.map(caption).join('') : String(tree);
export const find = (tree, predicate) => {
  const match = nodes(tree).find(predicate);
  assert.ok(match, 'Controle ausente na tela');
  return match;
};
export const button = (tree, label) => find(tree, node => node.type === 'button' && caption(node) === label);
