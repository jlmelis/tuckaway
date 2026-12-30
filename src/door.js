// The front door: keeps Cloudflare's sign-in list in step with Tuckaway's people.
// Optional. Needs one secret, CF_API_TOKEN, that may edit Access apps and policies.
// It only ever touches the email list of one policy: the "Allow > Emails" policy on this app.

const FIELDS = ['name', 'decision', 'include', 'exclude', 'require', 'session_duration', 'approval_groups', 'approval_required', 'isolation_required', 'purpose_justification_required', 'purpose_justification_prompt', 'mfa_config', 'connection_rules', 'policy_resolution_account_id'];
const emailOf = (rule) => rule?.email?.email?.toLowerCase();
const listOnly = (p) => p.decision === 'allow' && p.include?.length && p.include.every(emailOf) && !p.require?.length && !p.exclude?.length;

export function frontDoor(env, aud, accountId) {
  const account = env.CF_ACCOUNT_ID || accountId;
  const on = !!env.CF_API_TOKEN;

  async function cf(method, path, data) {
    if (!account) throw new Error('Add a CF_ACCOUNT_ID secret with your Cloudflare account ID.');
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/access/${path}`, {
      method, headers: { authorization: `Bearer ${env.CF_API_TOKEN.trim()}`, 'content-type': 'application/json' }, body: data && JSON.stringify(data),
    });
    const out = await r.json().catch(() => null);
    if (r.status === 401 || r.status === 403) throw new Error('Cloudflare turned down the key. It needs permission to edit Access apps and policies.');
    if (!r.ok || !out?.success) throw new Error(out?.errors?.[0]?.message || `Cloudflare answered with error ${r.status}.`);
    return out.result;
  }
  async function policy() {
    const app = (await cf('GET', `apps?aud=${encodeURIComponent(aud)}`)).find((a) => a.aud === aud);
    if (!app) throw new Error('Couldn’t find this app in Cloudflare Access with that key.');
    for (const p of (app.policies || []).slice(0, 10)) {
      if (p.decision !== 'allow' || p.reusable === false) continue;
      const full = await cf('GET', `policies/${p.id}`);
      if (!listOnly(full)) continue;
      if (full.app_count > 1) throw new Error(`The “${full.name}” policy is shared with other apps, so Tuckaway won’t change it. Give Tuckaway its own.`);
      return full;
    }
    throw new Error('Add a policy to this app with Action “Allow” and Include “Emails”, listing at least one person.');
  }
  async function change(edit) {
    if (!on) return { state: 'off' };
    try {
      const p = await policy();
      const now = p.include.map(emailOf), next = [...new Set(edit(now))];
      if (next.length !== now.length || next.some((e) => !now.includes(e))) {
        const data = Object.fromEntries(FIELDS.filter((k) => p[k] !== undefined && p[k] !== null).map((k) => [k, p[k]]));
        await cf('PUT', `policies/${p.id}`, { ...data, include: next.map((email) => ({ email: { email } })) });
      }
      return { state: 'ok' };
    } catch (e) { return { state: 'error', message: e.message }; }
  }
  return {
    add: (...emails) => change((list) => [...list, ...emails]),
    // A policy can't be empty, so the last address out is replaced by the admin's.
    remove: (email, admin) => change((list) => { const left = list.filter((e) => e !== email); return left.length ? left : [admin]; }),
    async list() {
      if (!on) return { state: 'off' };
      try { return { state: 'ok', emails: (await policy()).include.map(emailOf) }; } catch (e) { return { state: 'error', message: e.message }; }
    },
  };
}
