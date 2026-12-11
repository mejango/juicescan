// Each deployment can have a different project ID and owner. JBPermissions grants are keyed by grantor,
// operator and scope. Only grants from the current project NFT owner confer authority here.
export async function fetchPermissionOperators(deployments, { readProjectOwner, readPermissionPage, isRevOwner, isLiveRevnetOperator }) {
  const snapshots = await Promise.all(deployments.map(async ({ chainId, projectId }) => {
    const snapshot = { chainId, projectId, grants: [], owner: null, unavailable: false, revnet: false };
    try {
      const account = await readProjectOwner(chainId, projectId);
      if (!/^0x[0-9a-f]{40}$/i.test(account) || /^0x0{40}$/i.test(account)) throw new Error('Missing owner');
      snapshot.owner = account.toLowerCase();
      snapshot.revnet = isRevOwner(chainId, account);
      const pages = await Promise.all([projectId, 0].map(async scope => {
        try {
          const page = await readPermissionPage(snapshot.owner, chainId, scope);
          return await Promise.all(page.items.filter(row =>
            Number(row.chainId) === chainId && row.projectId != null && Number(row.projectId) === scope && row.account?.toLowerCase() === snapshot.owner &&
            row.operator && row.permissions?.some(id => Number(id) > 0)
          ).map(async row => {
            const grant = { ...row, wildcard: scope === 0, isRevnetOperator: false };
            if (snapshot.revnet && scope !== 0) {
              try { grant.isRevnetOperator = await isLiveRevnetOperator(chainId, projectId, row.operator); }
              catch { snapshot.unavailable = true; }
            }
            return grant;
          }));
        } catch { snapshot.unavailable = true; return []; }
      }));
      snapshot.grants = pages.flat();
    } catch { snapshot.unavailable = true; }
    return snapshot;
  }));
  const owners = new Map(), grants = new Map();
  for (const { chainId, owner, revnet, grants: rows } of snapshots) {
    if (!owner) continue;
    const ownerKey = owner + ':' + revnet;
    if (!owners.has(ownerKey)) owners.set(ownerKey, { account: owner, revnet, chains: [] });
    owners.get(ownerKey).chains.push(chainId);
    for (const row of rows) {
      const key = [ownerKey, row.operator.toLowerCase(), row.wildcard].join(':');
      if (!grants.has(key)) grants.set(key, { account: owner, revnet, operator: row.operator, wildcard: row.wildcard, chains: [], byChain: {}, revnetOperatorChains: [] });
      const grant = grants.get(key);
      if (!grant.byChain[chainId]) { grant.chains.push(chainId); grant.byChain[chainId] = []; }
      grant.byChain[chainId].push(...row.permissions.map(Number).filter(id => id > 0));
      if (row.isRevnetOperator && !grant.revnetOperatorChains.includes(chainId)) grant.revnetOperatorChains.push(chainId);
    }
  }
  const ids = list => Array.from(new Set(list)).sort((a, b) => a - b);
  for (const grant of grants.values()) {
    for (const cid of grant.chains) grant.byChain[cid] = ids(grant.byChain[cid]);
    grant.permsUnion = ids(Object.values(grant.byChain).flat());
    grant.differs = grant.chains.length !== deployments.length || grant.chains.some(cid => grant.byChain[cid].length !== grant.permsUnion.length);
  }
  return { owners: [...owners.values()], operators: [...grants.values()], unavailable: snapshots.filter(s => s.unavailable).map(s => s.chainId) };
}

export function renderPermissionsCard(project, deps) {
  const { deployments, readProjectOwner, readPermissionPage, isRevOwner, isLiveRevnetOperator, el, skel, addressNode, chainLogo, chainNameOf,
    openSetPermissionsModal, permissionLabel, permissionDesc, permissionIdsOnChain, truncAddr } = deps;
    var card = el('div', 'detail-card');
  var title = el('div', 'detail-card-title'); title.textContent = 'Permissions'; card.appendChild(title);
  var chainIds = deployments.map(function (d) { return d.chainId; });
  var intro = el('div', 'detail-card-body backoffice-intro');
  intro.textContent = 'The project owner can act directly. Other accounts can use the permissions listed for each chain.';
  card.appendChild(intro);

  var body = el('div'); body.appendChild(skel('100%', '40px')); card.appendChild(body);
  fetchPermissionOperators(deployments, { readProjectOwner, readPermissionPage, isRevOwner, isLiveRevnetOperator }).then(function (result) {
    body.innerHTML = '';
    result.owners.forEach(function (group) {
      var row = el('div', 'powers-row');
      var head = el('div', 'powers-head');
      head.appendChild(addressNode(group.account, group.chains[0]));
      var label = el('span', 'powers-state on'); label.textContent = 'Project owner'; head.appendChild(label);
      group.chains.forEach(function (cid) { head.appendChild(chainLogo(cid, chainNameOf(cid))); });
      row.appendChild(head);
      if (!group.revnet) {
        var add = el('button', 'operator-cta powers-act'); add.textContent = '+ Add operator';
        add.addEventListener('click', function () { openSetPermissionsModal(project, group); });
        row.appendChild(add);
      }
      body.appendChild(row);
    });
    if (result.unavailable.length) {
      var warning = el('div', 'powers-desc');
      warning.textContent = 'Could not verify all permissions on ' + result.unavailable.map(chainNameOf).join(', ') + '.';
      body.appendChild(warning);
    }
    var ops = result.operators;
    if (!ops.length && !result.unavailable.length) {
      var empty = el('div', 'powers-desc');
      empty.textContent = 'No other accounts have been granted permissions, according to the indexer. '
        + 'Grants are read from the index, so one made very recently may not appear yet.';
      body.appendChild(empty);
    } else {
      ops.forEach(function (g) {
        var row = el('div', 'powers-row');
        var head = el('div', 'powers-head');
        var lab = el('span', 'powers-label'); lab.appendChild(addressNode(g.operator, g.chains[0])); head.appendChild(lab);
        if (g.revnetOperatorChains.length) { var b = el('span', 'powers-state on'); b.textContent = 'Revnet operator'; b.title = g.revnetOperatorChains.map(chainNameOf).join(', '); head.appendChild(b); }
        if (g.wildcard) {
          var wc = el('span', 'powers-state'); wc.textContent = 'All projects';
          wc.title = 'Granted on project 0: the wildcard scope. This applies to EVERY project ' + truncAddr(g.account) + ' owns, not just this one.';
          head.appendChild(wc);
        }
        if (g.differs && chainIds.length > 1) {
          var df = el('span', 'powers-state'); df.textContent = 'Differs by chain';
          df.title = 'This operator does not hold the same powers on every chain, see the chain badges below.';
          head.appendChild(df);
        }
        row.appendChild(head);
        var list = el('div', 'perm-list');
        g.permsUnion.forEach(function (id) {
          var it = el('div', 'perm-list-item');
          var nm = el('span', 'perm-list-name'); nm.textContent = permissionLabel(id); it.appendChild(nm);
          var ds = el('span', 'perm-list-desc'); ds.textContent = permissionDesc(id); it.appendChild(ds);
          // Which chains actually carry this id. A union with no per-chain breakdown reads as
          // "everywhere" for a power the operator may hold on exactly one chain.
          if (chainIds.length > 1) {
            var on = el('span', 'perm-list-chains'); on.title = 'Granted on';
            g.chains.forEach(function (cid) {
              if (permissionIdsOnChain(g, cid).indexOf(id) === -1) return;
              on.appendChild(chainLogo(cid, chainNameOf(cid)));
            });
            it.appendChild(on);
          }
          list.appendChild(it);
        });
        row.appendChild(list);
        if (!g.revnet) {
          var act = el('button', 'operator-cta powers-act'); act.textContent = 'Edit permissions';
          act.addEventListener('click', function (e) { e.preventDefault(); openSetPermissionsModal(project, g); });
          row.appendChild(act);
        }
        body.appendChild(row);
      });
    }
  }).catch(function () { body.innerHTML = ''; body.textContent = 'Could not read permissions.'; });
  return card;
}

