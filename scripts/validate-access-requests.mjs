import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { maskPhone } from '../utils.js';

const account = { uid: 'test-user', email: 'pessoa@example.test' };
const profilePath = 'artifacts/test/users/test-user/profile/info';
const directoryPath = 'artifacts/test/public/data/all_users/test-user';
const records = new Map();
const snapshot = (data, metadata = {}) => ({ exists: () => data !== undefined, data: () => data, metadata });
const doc = (_, ...segments) => segments.join('/');
const auth = { currentUser: account };
let failCommit = false;
const runTransaction = async (_, callback) => {
  const writes = new Map();
  await callback({
    get: async path => snapshot(records.get(path)),
    set: (path, data) => writes.set(path, data),
    update: (path, data) => { assert.ok(records.has(path)); writes.set(path, { ...records.get(path), ...data }); }
  });
  if (failCommit) throw new Error('Falha de teste');
  for (const [path, data] of writes) records.set(path, data);
};
const icons = 'AlertTriangle ArrowLeft CheckCircle2 Edit2 Eye EyeOff Lock Mail Search Shield ShieldCheck Store Trash2 UserCog X'.split(' ');
const api = {
  ...Object.fromEntries(icons.map(name => [name, name])),
  db: {}, auth, APP_ID: 'test', ADMIN_EMAIL: 'admin@example.test', doc, collection: doc,
  query: (...args) => args, where: (...args) => args, serverTimestamp: () => 'data do teste',
  runTransaction, maskPhone, Pagination: 'Pagination'
};
const renderComponent = (file, name, dependencies) => {
  const slots = [];
  let cursor = 0;
  const useState = initial => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
    return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
  };
  const useEffect = effect => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = effect();
  };
  const React = { createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }) };
  const bindings = { ...api, React, useState, useEffect, ...dependencies };
  const source = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    .replace(/^import\s[\s\S]*?;\r?$/gm, '').replace(/^export /gm, '').split('const root = createRoot(')[0];
  const component = Function(...Object.keys(bindings), source + '\nreturn ' + name)(...Object.values(bindings));
  return (props = {}) => { cursor = 0; return component(props); };
};
const nodes = tree => tree && typeof tree === 'object' ? [tree, ...tree.children.flatMap(nodes)] : [];
const caption = tree => tree == null || tree === false ? '' : typeof tree === 'object' ? tree.children.map(caption).join('') : String(tree);
const find = (tree, predicate) => {
  const match = nodes(tree).find(predicate);
  assert.ok(match, 'Controle ausente na tela');
  return match;
};
const button = (tree, label) => find(tree, node => node.type === 'button' && caption(node) === label);
const submit = tree => find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} });

let creations = 0;
const signup = renderComponent('auth-screen-v71.js', 'AuthScreen', {
  createUserWithEmailAndPassword: async () => { creations++; return { user: account }; }
});
button(signup(), 'Criar conta').props.onClick();
for (const [placeholder, value] of [
  ['seu@email.com', account.email], ['Seu nome', 'Pessoa de teste'], ['(00) 00000-0000', '85999999999'],
  ['Mínimo 6 caracteres', 'teste-local'], ['Repita a senha', 'teste-local']
]) find(signup(), node => node.props.placeholder === placeholder).props.onChange({ target: { value } });

// A conta de autenticação sobrevive a uma falha na gravação. A retomada usa o mesmo UID.
failCommit = true;
await submit(signup());
assert.equal(creations, 1);
assert.equal(records.size, 0);
const resume = () => signup({ incompleteUser: account });
assert.match(caption(resume()), /Conclua seu cadastro/);
failCommit = false;
await submit(resume());
assert.equal(creations, 1);
assert.deepEqual(records.get(profilePath), records.get(directoryPath));
assert.equal(records.get(profilePath).status, 'pending');
assert.equal(records.get(profilePath).approved, false);
assert.equal(records.get(profilePath).role, 'user');
assert.equal(records.get(profilePath).name, 'Pessoa de teste');

let authChanged, profileChanged, signouts = 0;
const app = renderComponent('app-runtime-v75.js', 'App', {
  AuthScreen: 'AuthScreen',
  onAuthStateChanged: (_, next) => { authChanged = next; return () => {}; },
  onSnapshot: (path, options, next) => {
    assert.equal(path, profilePath);
    assert.equal(options.includeMetadataChanges, true);
    profileChanged = next;
    return () => {};
  },
  signOut: async () => { signouts++; }
});
app();
authChanged(account);
profileChanged(snapshot(undefined));
assert.equal(app().props.incompleteUser, account);
profileChanged(snapshot(records.get(profilePath), { hasPendingWrites: true }));
profileChanged(snapshot(records.get(profilePath), { fromCache: true }));
assert.equal(signouts, 0);
profileChanged(snapshot(records.get(profilePath)));
assert.match(caption(app()), /Cadastro em análise/);
assert.equal(signouts, 1);

let listChanged, countChanged;
const panel = renderComponent('auth-admin.js', 'AdminUsersPanel', {
  onSnapshot: (_, next) => { listChanged = next; return () => {}; },
  console: { error() {} }
});
const badge = renderComponent('auth-admin.js', 'AdminAccessButton', {
  onSnapshot: (query, next) => {
    assert.deepEqual(query[1], ['approved', '==', false]);
    countChanged = next;
    return () => {};
  }
});
auth.currentUser = { uid: 'admin' };
panel(); badge();
const directoryEntry = (id, data) => ({ id, data: () => data });
const syncList = () => {
  const others = Array.from({ length: 12 }, (_, i) => directoryEntry('old-' + i, { name: 'Anterior', approved: true }));
  const request = directoryEntry(account.uid, records.get(directoryPath));
  listChanged({ docs: [...others, request] });
  countChanged({ docs: [request].filter(entry => !entry.data().approved) });
};
syncList();
assert.match(badge().props['aria-label'], /1 cadastro pendente/);
const firstRow = nodes(panel()).find(node => node.props.className?.includes('admin-user-row'));
assert.equal(firstRow.props.key, account.uid);
const staleApproval = button(firstRow, 'Aprovar');
await button(firstRow, 'Recusar').props.onClick();
assert.equal(records.get(profilePath).status, 'blocked');
await staleApproval.props.onClick();
assert.equal(records.get(profilePath).approved, false);
assert.match(caption(panel()), /O cadastro mudou/);
syncList();
assert.doesNotMatch(badge().props['aria-label'], /pendente/);
find(panel(), node => node.type === 'input').props.onChange({ target: { value: account.email } });
assert.match(caption(panel()), /Bloqueado/);
auth.currentUser = account;
profileChanged(snapshot(records.get(profilePath)));
assert.match(caption(app()), /bloqueado/);
await submit(resume());
assert.equal(records.get(profilePath).status, 'blocked');

// Outra solicitação é aprovada. A próxima sessão recebe a decisão do perfil privado.
const pending = { ...records.get(directoryPath), status: 'pending', approved: false };
records.set(directoryPath, pending); records.set(profilePath, pending);
auth.currentUser = { uid: 'admin' };
syncList();
await button(panel(), 'Aprovar').props.onClick();
assert.equal(records.get(directoryPath).approved, true);
assert.equal(records.get(profilePath).status, 'active');
auth.currentUser = account;
profileChanged(snapshot(records.get(profilePath)));
assert.equal(app().type.name, 'Dashboard');

const removed = { approved: false, status: 'deleted' };
records.set(profilePath, removed); records.delete(directoryPath);
await submit(resume());
assert.equal(records.has(directoryPath), false);
profileChanged(snapshot(removed));
assert.match(caption(app()), /foi removido/);
console.log('Cadastro, retomada, contagem de pendências, aprovação e recusa validados.');
