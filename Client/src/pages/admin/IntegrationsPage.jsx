import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import toast from 'react-hot-toast';
import orgApi from '../../api/org.api.js';
import LoadingSpinner from '../../components/common/LoadingSpinner.jsx';
import { groupCount, parseRepos, reposWithUse } from '../../utils/repos.js';

const errorMessage = (error, fallback) => error.response?.data?.message || fallback;

const RESULTS = {
  works: { text: 'Works', className: 'text-presenceGreen' },
  no_access: { text: 'Not found, or the token has no access to its issues', className: 'text-warning' },
  token_refused: { text: 'GitHub refused the token. It may have expired: replace it', className: 'text-warning' },
  unreachable: { text: 'GitHub could not be reached or is busy. Try again later', className: 'text-warning' },
};

const STATUS = {
  connected: 'connected',
  not_connected: 'not connected',
  unreadable: 'not working: the saved token cannot be read. Connect again with a new token',
};

// The token box is not kept in React state: its value is read once, when it is sent, and the box is emptied at the same moment.
function ConnectionForm({ withToken, repos, busy, error, onError, onSave, onCancel }) {
  const tokenRef = useRef(null);
  const id = useId();

  const submit = (event) => {
    event.preventDefault();
    const names = parseRepos(new FormData(event.currentTarget).get('repos'));
    const token = tokenRef.current?.value.trim();
    if (tokenRef.current) tokenRef.current.value = '';
    if (!names) onError('Write each repo as owner/name, for example acme/website.');
    else void onSave(withToken ? { token, repos: names } : { repos: names });
  };

  return (
    <form className="space-y-4 border-t-2 border-border pt-4" onSubmit={submit} aria-label={withToken ? 'Connect GitHub' : 'Change repos'}>
      {withToken && (
        <div>
          <label htmlFor={`${id}-token`} className="text-sm font-bold text-primaryText">GitHub token</label>
          <input id={`${id}-token`} ref={tokenRef} type="password" className="brutal-input mt-1" autoComplete="off" spellCheck={false} maxLength={255} required autoFocus disabled={busy} aria-describedby={`${id}-token-help`} />
          <p id={`${id}-token-help`} className="mt-1 text-xs leading-5 text-secondaryText">It is stored encrypted in the app gateway and never shown again. This box is emptied when you save, also if saving fails.</p>
        </div>
      )}
      <div>
        <label htmlFor={`${id}-repos`} className="text-sm font-bold text-primaryText">Repos that groups may use</label>
        <textarea id={`${id}-repos`} name="repos" className="brutal-input mt-1 font-mono" rows={4} defaultValue={repos.join('\n')} placeholder={'acme/website\nacme/app'} autoCapitalize="none" autoComplete="off" spellCheck={false} required autoFocus={!withToken} disabled={busy} aria-describedby={`${id}-repos-help`} />
        <p id={`${id}-repos-help`} className="mt-1 text-xs leading-5 text-secondaryText">One on each line, as owner/name. At most 50.{withToken ? '' : ' The saved token stays. It must also have access to a repo you add.'}</p>
      </div>
      {error && <p role="alert" className="text-sm font-bold text-warning">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="brutal-button" disabled={busy}>{busy ? 'Saving...' : 'Save'}</button>
        <button type="button" className="brutal-button" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function TokenHelp() {
  return (
    <section className="brutal-panel space-y-3 text-sm leading-6 text-secondaryText" aria-labelledby="token-heading">
      <h2 id="token-heading" className="section-label text-primaryText">How to make the token</h2>
      <ol className="list-decimal space-y-1 pl-5">
        <li>
          Open <a className="inline-flex items-center gap-1 font-bold text-primaryText underline" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">a new fine-grained token<ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /><span className="sr-only">(opens GitHub in a new tab)</span></a> on GitHub.
        </li>
        <li>Choose the owner of the repos, and an end date. After that date you need a new token here.</li>
        <li>Under &quot;Repository access&quot;, choose &quot;Only select repositories&quot;, and then only the repos that groups should use.</li>
        <li>Under &quot;Permissions&quot;, add &quot;Issues&quot; with &quot;Read-only&quot;. GitHub adds &quot;Metadata&quot; itself. Add nothing else.</li>
        <li>Create the token, copy it, and paste it here.</li>
      </ol>
      <p>
        <strong className="text-primaryText">Who can read the issues then:</strong> you or another admin connect a repo to a group, in the group&apos;s details. From then on everyone in that group can ask @AI about its issues, also people who join later and people without access to the repo on GitHub.
      </p>
    </section>
  );
}

function IntegrationsPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState(null); // 'connect' or 'repos'
  const [formError, setFormError] = useState(''); // here, because the form starts anew when someone else changed the connection
  const [busy, setBusy] = useState('');
  const [results, setResults] = useState({});

  const load = useCallback(() => orgApi.github.get()
    .then((loaded) => { setData(loaded); setError(''); })
    .catch((failure) => { setData(null); setError(errorMessage(failure, 'The connection could not be loaded.')); }), []);
  useEffect(() => { void load(); }, [load]);

  // Returns the message if it failed. What is shown is loaded again either way: someone else may have changed it.
  const run = async (name, work, fallback) => {
    setBusy(name);
    try {
      await work();
      return null;
    } catch (failure) {
      return errorMessage(failure, fallback);
    } finally {
      if (name !== 'test') {
        setResults({});
        await load();
      }
      setBusy('');
    }
  };

  const show = (name) => { setForm(name); setFormError(''); };

  const save = async (values) => {
    setFormError('');
    const { version } = data.connection;
    const failed = await run('save', () => (values.token === undefined ? orgApi.github.changeRepos({ ...values, version }) : orgApi.github.connect({ ...values, version })), 'Could not save the connection.');
    if (failed) {
      setFormError(failed);
      return;
    }
    show(null);
    toast.success('Saved. Test it now to see if GitHub accepts the token.');
  };

  const test = async () => {
    setResults({});
    const failed = await run('test', async () => setResults(Object.fromEntries((await orgApi.github.test()).map(({ repo, result }) => [repo, result]))), 'The connection could not be tested.');
    if (failed) toast.error(failed);
  };

  const disconnect = async () => {
    const used = groupCount(data.usage);
    const groups = used ? `${used} ${used === 1 ? 'group uses' : 'groups use'} it now. Each keeps its repo setting, which works again if you connect again.\n\n` : '';
    if (!window.confirm(`Disconnect GitHub for the whole company?\n\n@AI can then no longer read any issue. ${groups}The saved token is deleted here. Also delete it on GitHub.`)) return;
    show(null);
    const failed = await run('disconnect', orgApi.github.disconnect, 'Could not disconnect GitHub.');
    if (failed) toast.error(failed);
    else toast.success('GitHub is disconnected. Also delete the token on GitHub.');
  };

  const header = (
    <header>
      <p className="section-label">Admin</p>
      <h1 className="mt-2 text-2xl font-black uppercase tracking-[0.12em] text-primaryText">Integrations</h1>
    </header>
  );

  if (error) {
    return (
      <div className="max-w-3xl space-y-4">
        {header}
        <div role="alert" className="brutal-panel space-y-3">
          <p className="text-sm text-primaryText">{error}</p>
          <p className="text-xs text-secondaryText">Chat, files and questions without GitHub keep working.</p>
          <button type="button" className="brutal-button" onClick={() => { setError(''); void load(); }}>Try again</button>
        </div>
      </div>
    );
  }
  if (!data) return <LoadingSpinner label="Loading integrations" />;
  if (!data.available) {
    return (
      <div className="max-w-3xl space-y-4">
        {header}
        <p className="brutal-panel text-sm leading-6 text-primaryText">Apps are not set up on this server. The person who runs Collix has to set up the app gateway first. Everything else works without it.</p>
      </div>
    );
  }

  const { connection, usage } = data;
  const connected = connection.status === 'connected';
  const rows = reposWithUse(connection.repos, usage);

  return (
    <div className="max-w-3xl space-y-4 pb-4">
      {header}
      <section className="brutal-panel space-y-4" aria-labelledby="github-heading">
        <h2 id="github-heading" className="section-label text-primaryText">GitHub issues</h2>
        <p role="status" className="text-sm text-primaryText">
          GitHub is <strong>{STATUS[connection.status]}</strong>.
          {connected && <span className="block text-xs text-secondaryText">{connection.updatedAt ? `Last changed on ${new Date(connection.updatedAt).toLocaleString()}. ` : ''}Collix reads issues only. It cannot change anything on GitHub.</span>}
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="brutal-button" disabled={Boolean(busy)} aria-expanded={form === 'connect'} onClick={() => show('connect')}>{connected ? 'Replace token' : 'Connect'}</button>
          {connected && <button type="button" className="brutal-button" disabled={Boolean(busy)} aria-expanded={form === 'repos'} onClick={() => show('repos')}>Change repos</button>}
          {connected && <button type="button" className="brutal-button" disabled={Boolean(busy)} onClick={test}>{busy === 'test' ? 'Testing...' : 'Test'}</button>}
          {connection.status !== 'not_connected' && <button type="button" className="brutal-button border-warning text-warning" disabled={Boolean(busy)} onClick={disconnect}>Disconnect</button>}
        </div>
        {form && <ConnectionForm key={`${form} ${connection.version}`} withToken={form === 'connect'} repos={connection.repos} busy={busy === 'save'} error={formError} onError={setFormError} onSave={save} onCancel={() => show(null)} />}
      </section>

      {rows.length > 0 && (
        <section className="brutal-panel space-y-3" aria-labelledby="repos-heading">
          <h2 id="repos-heading" className="section-label text-primaryText">Repos and groups</h2>
          <ul className="divide-y-2 divide-border/30" aria-live="polite">
            {rows.map(({ repo, listed, used }) => (
              <li key={repo} className="space-y-1 py-2 text-sm [overflow-wrap:anywhere]">
                <p className="font-bold text-primaryText">{repo}</p>
                <p className="text-xs text-secondaryText">{used ? `Used by ${used}.` : 'No group uses it yet.'}</p>
                {!(listed && connected) && <p className="text-xs font-bold text-warning">Not active: {connected ? 'this repo is no longer in the list of your company' : 'GitHub is not connected'}.</p>}
                {results[repo] && <p className={`text-xs font-bold ${RESULTS[results[repo]].className}`}>{RESULTS[results[repo]].text}.</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <TokenHelp />
    </div>
  );
}

export default IntegrationsPage;
