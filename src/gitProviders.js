export function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin);
}

export function base64ToUtf8(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

const GH_API = ['https://api', 'github', 'com'].join('.');
const BB_API = `${['https://api', 'bitbucket', 'org'].join('.')  }/2.0`;

export function parseGitUrl(rawUrl, configuredHosts = {}) {
  let u;
  try { u = new URL(rawUrl); } catch { return null; }

  const host = u.host.toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean);
  const p0 = parts.at(0);
  const p1 = parts.at(1);
  const p2 = parts.at(2);
  const p3 = parts.at(3);
  const p4 = parts.at(4);

  // 1. GitHub (Web blob/raw or raw host, with optional /refs/heads/ or /refs/tags/)
  if (host === 'github.com' && parts.length >= 5 && (p2 === 'blob' || p2 === 'raw')) {
    const hasRefs = p3 === 'refs' && (p4 === 'heads' || p4 === 'tags') && parts.length >= 7;
    const branchIdx = hasRefs ? 5 : 3;
    return {
      provider: 'github',
      origin: GH_API,
      owner: p0,
      repo: p1,
      branch: decodeURIComponent(parts.at(branchIdx)),
      path: parts.slice(branchIdx + 1).map(decodeURIComponent).join('/'),
    };
  }
  if (host.endsWith('githubusercontent.com') && parts.length >= 4) {
    const hasRefs = p2 === 'refs' && (p3 === 'heads' || p3 === 'tags') && parts.length >= 6;
    const branchIdx = hasRefs ? 4 : 2;
    return {
      provider: 'github',
      origin: GH_API,
      owner: p0,
      repo: p1,
      branch: decodeURIComponent(parts.at(branchIdx)),
      path: parts.slice(branchIdx + 1).map(decodeURIComponent).join('/'),
    };
  }

  // 2. GitLab (gitlab.com or self-hosted /-/blob/ or /-/raw/)
  const dashIdx = parts.indexOf('-');
  if (dashIdx >= 2 && (parts.at(dashIdx + 1) === 'blob' || parts.at(dashIdx + 1) === 'raw') && parts.length >= dashIdx + 4) {
    return {
      provider: 'gitlab',
      origin: u.origin,
      projectPath: parts.slice(0, dashIdx).map(decodeURIComponent).join('/'),
      branch: decodeURIComponent(parts.at(dashIdx + 2)),
      path: parts.slice(dashIdx + 3).map(decodeURIComponent).join('/'),
    };
  }

  // 3. Bitbucket Cloud
  if (host === 'bitbucket.org' && parts.length >= 5 && (p2 === 'src' || p2 === 'raw')) {
    return {
      provider: 'bitbucket',
      origin: BB_API,
      owner: p0,
      repo: p1,
      branch: decodeURIComponent(p3),
      path: parts.slice(4).map(decodeURIComponent).join('/'),
    };
  }

  // 4. Gitea / Forgejo
  const isGitea = host === 'codeberg.org' || configuredHosts.gitea?.includes(host) || p2 === 'src';
  if (isGitea && parts.length >= 6 && (p2 === 'src' || p2 === 'raw') && p3 === 'branch') {
    return {
      provider: 'gitea',
      origin: u.origin,
      owner: p0,
      repo: p1,
      branch: decodeURIComponent(p4),
      path: parts.slice(5).map(decodeURIComponent).join('/'),
    };
  }

  return null;
}

export async function fetchGitFile(target, token) {
  const headers = {};

  if (target.provider === 'github' || target.provider === 'gitea') {
    if (token) headers.Authorization = target.provider === 'github' ? `Bearer ${token}` : `token ${token}`;
    const base = target.provider === 'github' ? target.origin : `${target.origin}/api/v1`;
    const apiUrl = `${base}/repos/${target.owner}/${target.repo}/contents/${encodeURI(target.path)}?ref=${encodeURIComponent(target.branch)}`;
    const res = await fetch(apiUrl, { headers });
    if (!res.ok) throw new Error(`${target.provider.toUpperCase()} HTTP ${res.status}`);
    const data = await res.json();
    return { content: base64ToUtf8(data.content), sha: data.sha };
  }

  if (target.provider === 'gitlab') {
    if (token) headers['PRIVATE-TOKEN'] = token;
    const proj = encodeURIComponent(target.projectPath);
    const file = encodeURIComponent(target.path);
    const apiUrl = `${target.origin}/api/v4/projects/${proj}/repository/files/${file}?ref=${encodeURIComponent(target.branch)}`;
    const res = await fetch(apiUrl, { headers });
    if (!res.ok) throw new Error(`GitLab HTTP ${res.status}`);
    const data = await res.json();
    return { content: base64ToUtf8(data.content), sha: data.blob_id || null };
  }

  if (target.provider === 'bitbucket') {
    if (token) {
      headers.Authorization = token.includes(':') ? `Basic ${btoa(token)}` : `Bearer ${token}`;
    }
    const apiUrl = `${target.origin}/repositories/${target.owner}/${target.repo}/src/${encodeURIComponent(target.branch)}/${encodeURI(target.path)}`;
    const res = await fetch(apiUrl, { headers });
    if (!res.ok) throw new Error(`Bitbucket HTTP ${res.status}`);
    return { content: await res.text(), sha: null };
  }

  throw new Error('Unsupported Git provider');
}

export async function commitGitFile(target, token, newContent, message, sha = null) {
  if (!token) throw new Error(`No API token configured for ${target.provider}.`);

  if (target.provider === 'github' || target.provider === 'gitea') {
    const base = target.provider === 'github' ? target.origin : `${target.origin}/api/v1`;
    const apiUrl = `${base}/repos/${target.owner}/${target.repo}/contents/${encodeURI(target.path)}`;
    const res = await fetch(apiUrl, {
      method: 'PUT',
      headers: {
        Authorization: target.provider === 'github' ? `Bearer ${token}` : `token ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message,
        content: utf8ToBase64(newContent),
        branch: target.branch,
        ...(sha ? { sha } : {}),
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || `${target.provider.toUpperCase()} HTTP ${res.status}`);
    }
    const data = await res.json();
    return { newSha: data.content?.sha || null };
  }

  if (target.provider === 'gitlab') {
    const proj = encodeURIComponent(target.projectPath);
    const file = encodeURIComponent(target.path);
    const apiUrl = `${target.origin}/api/v4/projects/${proj}/repository/files/${file}`;
    const res = await fetch(apiUrl, {
      method: 'PUT',
      headers: { 'PRIVATE-TOKEN': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        branch: target.branch,
        content: newContent,
        commit_message: message,
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || `GitLab HTTP ${res.status}`);
    }
    return { newSha: null };
  }

  if (target.provider === 'bitbucket') {
    const apiUrl = `${target.origin}/repositories/${target.owner}/${target.repo}/src`;
    const form = new FormData();
    form.append('message', message);
    form.append('branch', target.branch);
    form.append(target.path, newContent);

    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        Authorization: token.includes(':') ? `Basic ${btoa(token)}` : `Bearer ${token}`,
      },
      body: form,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Bitbucket HTTP ${res.status}`);
    }
    return { newSha: null };
  }
}

export async function fetchAuthenticatedUser(provider, origin, token) {
  if (!token) return null;
  try {
    if (provider === 'github' || provider === 'gitea') {
      const base = provider === 'github' ? GH_API : `${origin}/api/v1`;
      const res = await fetch(`${base}/user`, {
        headers: { Authorization: provider === 'github' ? `Bearer ${token}` : `token ${token}` }
      });
      if (!res.ok) return null;
      const data = await res.json();
      return (data.login || data.username || '').toLowerCase() || null;
    }
    if (provider === 'gitlab') {
      const res = await fetch(`${origin}/api/v4/user`, {
        headers: { 'PRIVATE-TOKEN': token }
      });
      if (!res.ok) return null;
      const data = await res.json();
      return (data.username || '').toLowerCase() || null;
    }
    if (provider === 'bitbucket') {
      const res = await fetch(`${BB_API}/user`, {
        headers: { Authorization: token.includes(':') ? `Basic ${btoa(token)}` : `Bearer ${token}` }
      });
      if (!res.ok) return null;
      const data = await res.json();
      return (data.username || data.nickname || '').toLowerCase() || null;
    }
  } catch {
    return null;
  }
  return null;
}
