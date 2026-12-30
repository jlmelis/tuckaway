// Adding people, and what each of them can open.
import { api, dot, getState, h, inviteText, load, panel, tile, toast } from '/app.js';

const KEY_LINK = 'https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22access%22%2C%22type%22%3A%22edit%22%7D%5D&accountId=%2A&zoneId=all&name=Tuckaway';
const oops = (e) => toast(e.message);
const line = (label, act, cls = '') => h('button' + cls, { type: 'button', onclick: act }, label);

async function sendLink() {
  try {
    if (navigator.share) await navigator.share({ text: inviteText() });
    else { await navigator.clipboard.writeText(inviteText()); toast('Copied. Paste it into a message.'); }
  } catch (e) { if (e.name !== 'AbortError') toast(inviteText()); }
}
export function inviteBox(name, email, door) {
  const box = h('div.box', {},
    door?.state === 'ok' ? h('p', {}, h('b', {}, `${name} is in. `), 'Now send them the link.')
      : h('p', {}, h('b', {}, `${name} is on the list. `), door?.state === 'error' ? `But Cloudflare’s sign-in list wasn’t updated: ${door.message}` : `One more step: add ${email} to your Cloudflare Access policy, or they won’t get a sign-in code.`),
    h('button.primary', { type: 'button', onclick: sendLink }, navigator.share ? 'Send them the link' : 'Copy the invite message'),
    door?.state === 'off' && h('button', { type: 'button', onclick: doorPanel }, 'Do this automatically from now on'));
  return box;
}

const mine = () => getState().books.filter((b) => b.role === 'own');
const roles = (value, more, props) => h('select.bare', props, more, h('option', { value: 'edit', selected: value === 'edit' }, 'Can edit'), h('option', { value: 'view', selected: value === 'view' }, 'Can view'));

export async function peoplePanel(note) {
  let r;
  try { r = await api('GET', 'people'); } catch (e) { return oops(e); }
  const stuck = r.people.filter((p) => p.locked);
  panel('People', 'They only see notebooks shared with them.',
    note instanceof Node && note,
    h('button.primary', { type: 'button', onclick: () => addPanel() }, 'Add someone'),
    r.door.state === 'error' && h('div.box', {}, h('p', {}, h('b', {}, 'Cloudflare isn’t connected properly. '), r.door.message), h('button.tint', { type: 'button', onclick: doorPanel }, 'See the setup steps')),
    r.door.state === 'off' && !(note instanceof Node) && h('div.box', {}, h('p', {}, h('b', {}, 'Adding people takes two steps right now. '), 'Connect Cloudflare once and it takes one.'), h('button.tint', { type: 'button', onclick: doorPanel }, 'Set it up')),
    stuck.length > 0 && h('div.box', {}, h('p', {}, h('b', {}, `${stuck.map((p) => p.name).join(', ')} can’t sign in yet. `), 'They’re missing from Cloudflare’s sign-in list.'), h('button.tint', { type: 'button', onclick: async () => {
      try { const { door } = await api('POST', 'people', {}); if (door.state === 'error') toast(door.message); else { await peoplePanel(); toast('Done. They can sign in now.'); } } catch (e) { oops(e); }
    } }, 'Let them in')),
    h('div.lines', {}, r.people.map((p, i) => h('button', { type: 'button', onclick: () => personPanel(p) }, dot(p, i),
      h('span.grow', {}, h('b', {}, p.name + (p.email === getState().me.email ? ' (you)' : '')), h('small', {}, p.locked ? `${p.email} · can’t sign in yet` : p.started ? p.email : `${p.email} · hasn’t signed in yet`)), h('small', {}, p.admin ? 'Admin' : '›')))));
}

export function addPanel(start = {}) {
  const err = h('p.err', { role: 'alert', hidden: true });
  const name = h('input', { id: 'newname', maxLength: 60, autocomplete: 'off', autocapitalize: 'words', placeholder: 'Vickie' });
  const email = h('input', { id: 'newemail', type: 'email', autocomplete: 'off', placeholder: 'name@example.com', value: start.email || '' });
  const books = mine().map((b) => ({ b, pick: roles(start.book === b.id ? 'edit' : '', h('option', { value: '' }, 'Not shared'), { 'aria-label': `Access to ${b.name}` }) }));
  const go = h('button.primary', {}, 'Add');
  panel('Add someone', '', h('form', { noValidate: true, onsubmit: async (e) => {
    e.preventDefault(); go.disabled = true; err.hidden = true;
    try {
      const to = email.value.trim(), share = books.filter((x) => x.pick.value).map((x) => ({ id: x.b.id, role: x.pick.value }));
      const r = await api('PUT', 'people', { email: to, name: name.value, books: share });
      await load();
      return peoplePanel(inviteBox(name.value.trim() || to, to, r.door));
    } catch (x) { err.textContent = x.message; err.hidden = false; }
    go.disabled = false;
  } }, h('label.name', { htmlFor: 'newname' }, 'Name'), name, h('label.name', { htmlFor: 'newemail' }, 'Email'), email,
  h('b.cap', {}, 'What can they open?'), h('div.lines', {}, books.map(({ b, pick }) => h('div', {}, tile(b), h('b.grow', {}, b.name), pick))), err, go));
  name.focus();
}

function personPanel(p) {
  const { me } = getState();
  const list = mine();
  panel(p.name, p.email,
    p.email !== me.email && h('div.lines', {}, h('b.cap', {}, 'Your notebooks they can open'), list.map((b) => {
      const m = b.members.find((x) => x.email === p.email);
      return h('div', {}, tile(b), h('b.grow', {}, b.name), m?.role === 'own' ? h('b', {}, 'Owner') : roles(m?.role, h('option', { value: '' }, 'Not shared'), { 'aria-label': `Access to ${b.name}`, onchange: async (e) => {
        try { await api('PUT', `books/${b.id}/members`, { email: p.email, role: e.target.value || null }); await load(); toast('Saved.'); } catch (x) { oops(x); personPanel(p); }
      } }));
    })),
    h('div.lines', {},
      p.email !== me.email && line('Send them the link', sendLink),
      !p.admin && line('Remove from Tuckaway', async () => {
        if (!confirm(`Remove ${p.name}? They lose access right away. Notebooks they shared pass to you; their private ones stay locked.`)) return;
        try {
          const { door } = await api('DELETE', 'people', { email: p.email });
          await load(); await peoplePanel();
          toast(door.state === 'ok' ? `${p.name} was removed.` : `${p.name} was removed. Take them out of your Cloudflare policy too.`);
        } catch (e) { oops(e); }
      }, '.danger'),
      line('Back to People', () => peoplePanel())));
}

function doorPanel() {
  panel('Connect Cloudflare', 'About two minutes, once. After this, adding someone here also lets them sign in.',
    h('ol.steps', {},
      h('li', {}, h('a', { href: KEY_LINK, target: '_blank', rel: 'noopener' }, 'Create a key in Cloudflare'), '. The permission is filled in for you: Access: Apps and Policies, Edit. Limit it to your own account, then create it and copy the key.'),
      h('li', {}, 'In Cloudflare, open ', h('b', {}, 'Workers & Pages'), ', then your Tuckaway Worker, then ', h('b', {}, 'Settings'), ' and ', h('b', {}, 'Variables and Secrets'), '.'),
      h('li', {}, 'Add one. Type: ', h('b', {}, 'Secret'), '. Name: ', h('b', {}, 'CF_API_TOKEN'), '. Value: the key. Save and deploy.'),
      h('li', {}, 'Come back here and tap Check.')),
    h('p.soft', {}, 'Never paste the key into a note or a chat. Tuckaway uses it only to update the email list on this app’s own policy.'),
    h('button.primary', { type: 'button', onclick: async () => {
      try {
        const { door } = await api('GET', 'people');
        if (door.state === 'ok') { await peoplePanel(); toast('Connected.'); } else toast(door.state === 'off' ? 'No key found yet. It can take a minute after you save it.' : door.message);
      } catch (e) { oops(e); }
    } }, 'Check'));
}
