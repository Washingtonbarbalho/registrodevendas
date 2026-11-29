import assert from 'node:assert/strict';
import { renderComponent, nodes, caption, find, button } from './render-component.mjs';
import { maskPhone } from '../utils.js';

const account = { uid: 'test-user', email: 'pessoa@example.test' };
const profilePath = 'artifacts/test/users/test-user/profile/info';
const directoryPath = 'artifacts/test/public/data/all_users/test-user';
const records = new Map();
const snapshot = (data, metadata = {}) => ({ exists: () => data !== undefined, data: () => data, metadata });
const doc = (_, ...segments) => segments.join('/');
const auth = { currentUser: account };
let failCommit = false;
let failDirectory = false;
const deletedField = Symbol('campo removido');
const runTransaction = async (_, callback) => {
  const writes = new Map();
  const result = await callback({
    get: async path => snapshot(records.get(path)),
    set: (path, data, options) => writes.set(path, options?.merge ? { ...records.get(path), ...data } : data),
    update: (path, data) => { assert.ok(records.has(path)); writes.set(path, { ...records.get(path), ...data }); },
    delete: path => writes.set(path, null)
  });
  if (failCommit || (failDirectory && writes.has(directoryPath))) {
    throw Object.assign(new Error('Falha de teste'), { code: 'unavailable' });
  }
  for (const [path, data] of writes) {
    if (data === null) records.delete(path);
    else records.set(path, Object.fromEntries(Object.entries(data).filter(([, value]) => value !== deletedField)));
  }
  return result;
};
const icons = 'AlertTriangle ArrowLeft CheckCircle2 Edit2 Eye EyeOff Lock Mail Search Shield ShieldCheck Store Trash2 UserCog X'.split(' ');
const api = {
  ...Object.fromEntries(icons.map(name => [name, name])),
  db: {}, auth, APP_ID: 'test', ADMIN_EMAIL: 'admin@example.test', doc, collection: doc,
  query: (...args) => args, where: (...args) => args, serverTimestamp: () => 'data do teste',
  runTransaction, deleteField: () => deletedField, maskPhone, Pagination: 'Pagination'
};
const render = (file, name, dependencies) => renderComponent(file, name, { ...api, ...dependencies });
const submit = tree => find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} });

let creations = 0;
const signup = render('auth-screen-v71.js', 'AuthScreen', {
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
const accessStatus = render('auth-admin.js', 'accessStatus');
const page = new EventTarget();
page.document = new EventTarget();
page.document.visibilityState = 'visible';
page.navigator = { onLine: true };
let readServer = async () => snapshot(records.get(profilePath));
const app = render('app-runtime-v75.js', 'App', {
  AuthScreen: 'AuthScreen', accessStatus, window: page, getDocFromServer: () => readServer(),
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

let listChanged, countChanged, confirmDelete = false;
const panel = render('auth-admin.js', 'AdminUsersPanel', {
  onSnapshot: (_, next) => { listChanged = next; return () => {}; },
  showAppConfirm: async () => confirmDelete, console: { error() {} }
});
const badge = render('auth-admin.js', 'AdminAccessButton', {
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
  const request = records.has(directoryPath) ? [directoryEntry(account.uid, records.get(directoryPath))] : [];
  listChanged({ docs: [...others, ...request] });
  countChanged({ docs: request.filter(entry => !entry.data().approved) });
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
authChanged(account);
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
authChanged(account);
profileChanged(snapshot(records.get(profilePath)));
assert.equal(app().type.name, 'Dashboard');

// A leitura em cache suspende o acesso até uma nova confirmação do servidor.
profileChanged(snapshot(records.get(profilePath), { fromCache: true }));
assert.match(caption(app()), /Aguardando conexão/);
page.dispatchEvent(new Event('online'));
await new Promise(resolve => setImmediate(resolve));
assert.equal(app().type.name, 'Dashboard');

// Uma decisão atrasada não pode reabrir a loja depois que o administrador bloqueou o usuário.
const active = { ...records.get(profilePath), financialData: { exemplo: 10 } };
records.set(profilePath, active);
let finishRefresh;
readServer = () => new Promise(resolve => { finishRefresh = resolve; });
page.document.dispatchEvent(new Event('visibilitychange'));
auth.currentUser = { uid: 'admin' };
records.set(directoryPath, { ...records.get(directoryPath), status: 'blocked', approved: false });
syncList();
await button(panel(), 'Reaplicar bloqueio').props.onClick();
assert.equal(records.get(profilePath).approved, false);
auth.currentUser = account;
profileChanged(snapshot(records.get(profilePath)));
finishRefresh(snapshot(active));
await new Promise(resolve => setImmediate(resolve));
assert.match(caption(app()), /bloqueado/);
authChanged(account);
profileChanged(snapshot(records.get(profilePath)));
assert.match(caption(app()), /bloqueado/);

// Um erro no diretório não desfaz a restrição privada. A repetição só atualiza a lista.
auth.currentUser = { uid: 'admin' };
syncList();
await button(panel(), 'Permitir').props.onClick();
syncList();
failDirectory = true;
await button(panel(), 'Bloquear').props.onClick();
assert.equal(records.get(profilePath).status, 'blocked');
assert.equal(records.get(directoryPath).status, 'active');
assert.match(caption(panel()), /Falta atualizar a lista/);
failDirectory = false;
await button(panel(), 'Atualizar lista').props.onClick();
assert.equal(records.get(directoryPath).status, 'blocked');
syncList();
await button(panel(), 'Permitir').props.onClick();
assert.deepEqual(records.get(profilePath).financialData, active.financialData);

// Uma sincronização antiga não desfaz uma autorização posterior. Uma nova restrição limpa dados legados do diretório.
syncList();
failDirectory = true;
await button(panel(), 'Bloquear').props.onClick();
failDirectory = false;
records.set(profilePath, active);
await button(panel(), 'Atualizar lista').props.onClick();
assert.match(caption(panel()), /outra decisão/);
assert.equal(records.get(directoryPath).status, 'active');
records.set(directoryPath, { ...records.get(directoryPath), pixKey: 'valor de teste' });
await button(panel(), 'Bloquear').props.onClick();
assert.ok(!('pixKey' in records.get(directoryPath)));
assert.equal(records.get(profilePath).status, 'blocked');
syncList();
await button(panel(), 'Permitir').props.onClick();

// O cancelamento preserva o acesso. A exclusão confirmada impede nova entrada e novo cadastro pelo mesmo UID.
syncList();
const remove = () => find(panel(), node => node.props['aria-label'] === 'Revogar acesso').props.onClick();
await remove();
assert.equal(records.get(profilePath).status, 'active');
auth.currentUser = account;
authChanged(account);
profileChanged(snapshot(records.get(profilePath)));
assert.equal(app().type.name, 'Dashboard');
auth.currentUser = { uid: 'admin' };
confirmDelete = true;
failDirectory = true;
await remove();
assert.equal(records.get(profilePath).status, 'deleted');
assert.ok(records.has(directoryPath));
assert.match(caption(panel()), /Falta atualizar a lista/);
auth.currentUser = account;
profileChanged(snapshot(records.get(profilePath)));
assert.match(caption(app()), /foi removido/);
auth.currentUser = { uid: 'admin' };
failDirectory = false;
await button(panel(), 'Atualizar lista').props.onClick();
assert.equal(records.has(directoryPath), false);
assert.deepEqual(records.get(profilePath).financialData, active.financialData);
auth.currentUser = account;
await submit(resume());
assert.equal(records.has(directoryPath), false);
authChanged(account);
profileChanged(snapshot(records.get(profilePath)));
assert.match(caption(app()), /foi removido/);
console.log('Cadastro, retomada, autorização, sessão aberta, bloqueio, exclusão e sincronização do diretório validados.');
