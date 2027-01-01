(() => {
  'use strict';

  const WORKSPACES = Object.freeze([
    { key: 'directory', tabId: 'memberDirectoryTab', panelId: 'memberDirectoryPanel' },
    { key: 'usage', tabId: 'memberUsageTab', panelId: 'memberUsagePanel' },
    { key: 'tiers', tabId: 'memberTierSettingsTab', panelId: 'memberTierSettingsPanel' },
    { key: 'terms', tabId: 'memberTermsTab', panelId: 'memberTermsPanel' },
  ]);

  function initMemberWorkspaceTabs() {
    const items = WORKSPACES.map((workspace) => ({
      ...workspace,
      tab: document.getElementById(workspace.tabId),
      panel: document.getElementById(workspace.panelId),
    }));

    if (items.some((item) => !item.tab || !item.panel)) return;

    const joinTab = document.getElementById('memberJoinSettingsTab');
    const joinPanel = document.getElementById('memberJoinSettingsPanel');
    if (joinTab && joinPanel) items.push({ key: 'joinTechnicians', tab: joinTab, panel: joinPanel });
    const tab = document.getElementById('memberRewardsTab');
    const panel = document.getElementById('memberRewardsPanel');
    if (tab && panel) items.push({ key: 'rewards', tab, panel });

    const selectWorkspace = (key, focusTab = false) => {
      const available = items.filter((item) => !item.tab.disabled && item.tab.dataset.businessAllowed !== 'false');
      const next = available.some((item) => item.key === key) ? key : available[0]?.key;

      items.forEach((item) => {
        const selected = item.key === next;
        item.tab.setAttribute('aria-selected', String(selected));
        item.tab.tabIndex = selected ? 0 : -1;
        item.panel.classList.toggle('hidden', !selected);
        if (selected && focusTab) item.tab.focus();
      });
      window.dispatchEvent(new CustomEvent('member-workspace-selected', { detail: { workspace: next } }));
    };
    const applyRewards = tab && panel ? bindSettings(tab, panel, selectWorkspace, 'rewards') : undefined;
    const applyJoinTechnicians = joinTab && joinPanel ? bindSettings(joinTab, joinPanel, selectWorkspace, 'joinTechnicians') : undefined;
    window.MemberWorkspaceTabs = Object.freeze({ select: (key) => selectWorkspace(key), applyRewards, applyJoinTechnicians });

    items.forEach((item, index) => {
      item.tab.addEventListener('click', () => selectWorkspace(item.key));
      item.tab.addEventListener('keydown', (event) => {
        const available = items.filter((entry) => !entry.tab.disabled && entry.tab.dataset.businessAllowed !== 'false');
        const currentIndex = available.indexOf(item);
        let targetIndex = -1;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') targetIndex = (currentIndex + 1) % available.length;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') targetIndex = (currentIndex - 1 + available.length) % available.length;
        if (event.key === 'Home') targetIndex = 0;
        if (event.key === 'End') targetIndex = available.length - 1;
        if (targetIndex < 0) return;
        event.preventDefault();
        if (available[targetIndex]) selectWorkspace(available[targetIndex].key, true);
      });
    });

    const initiallySelected = items.find((item) => item.tab.getAttribute('aria-selected') === 'true');
    selectWorkspace(initiallySelected ? initiallySelected.key : 'directory');
  }

  // Only a fresh merchant bootstrap grants access. Opening the tab loads the
  // editor once, and no settings request runs as part of the admin startup.
  function bindSettings(tab, panel, selectWorkspace, key) {
    const joining = key === 'joinTechnicians';
    const title = joining ? '入會設定' : '會員獎勵';
    const editor = () => joining ? window.AdminMemberJoinSettings : window.AdminMembershipRewards;
    const list = panel.querySelector(joining ? '.member-join-content' : '.member-reward-list');
    let scope = null;
    let pending = null;
    let loading = null;

    function clear() {
      pending = null;
      scope = null;
      list.replaceChildren();
      tab.hidden = tab.disabled = true;
      tab.dataset.businessAllowed = 'false';
      if (tab.getAttribute('aria-selected') === 'true') selectWorkspace('directory');
    }

    function current(owner) {
      if (scope !== owner || !owner) return false;
      if (owner.session !== window.MemberAdminSession?.get() ||
          owner.generation !== window.BusinessContext?.generation ||
          (window.BusinessContext && window.BusinessContext.slug !== owner.business)) {
        clear();
        return false;
      }
      return true;
    }

    function loadEditor() {
      if (editor()) return Promise.resolve();
      if (!loading) loading = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = joining ? './member-join-settings.js?v=20270101-1' : './membership-rewards.js?v=20261228-2';
        script.onload = () => editor() ? resolve() : reject();
        script.onerror = () => { script.remove(); reject(); };
        document.head.append(script);
      }).finally(() => { loading = null; });
      return loading;
    }

    async function open(owner) {
      if (!current(owner) || owner.editor || owner.opening) return;
      owner.opening = true;
      list.textContent = '正在載入' + title + '…';
      try {
        await loadEditor();
        if (!current(owner)) return;
        owner.editor = editor().mount(list, owner, () => current(owner), clear);
      } catch {
        if (!current(owner)) return;
        list.textContent = '無法載入' + title + '。';
        const retry = document.createElement('button');
        retry.className = 'button button-outline';
        retry.type = 'button';
        retry.textContent = '重新載入';
        retry.onclick = () => open(owner);
        list.append(retry);
      } finally {
        owner.opening = false;
      }
    }

    function activate(access) {
      const session = window.MemberAdminSession?.get();
      if (!session) { pending = access; return; }
      if (session.config.business !== access.business ||
          (window.BusinessContext && window.BusinessContext.slug !== access.business) ||
          access.generation !== window.BusinessContext?.generation) return clear();
      if (current(scope) && scope.points === access.points && scope.serviceTime === access.serviceTime &&
          scope.business === access.business && scope.platform === access.platform) {
        scope.cards = access.cards;
        scope.editor?.updateCards?.(true);
        return;
      }
      clear();
      scope = { ...access, session };
      tab.hidden = tab.disabled = false;
      tab.dataset.businessAllowed = 'true';
    }

    function refreshVisible() {
      if (current(scope)) scope.editor?.refreshVisible();
    }
    window.addEventListener('member-admin-data-refreshed', () => {
      if (current(scope)) scope.editor?.refreshVisible(true);
    });
    document.addEventListener('visibilitychange', refreshVisible);
    document.getElementById('membersTab')?.addEventListener('click', () => queueMicrotask(refreshVisible));
    window.addEventListener('member-workspace-selected', event => {
      if (event.detail?.workspace === key) {
        void open(scope);
        refreshVisible();
      }
    });
    window.addEventListener('member-admin-session-ready', () => {
      if (pending) activate(pending);
      else if (scope) current(scope);
    });
    for (const event of ['native-admin:access-ended', 'member:access-ended', 'member-admin-session-cleared', 'pagehide'])
      window.addEventListener(event, clear);

    return data => {
      const capabilities = data.operatorCapabilities;
      if (!data.business?.slug || data.features?.membership !== true ||
          capabilities?.membershipSettings?.[key] !== true || (joining && data.features.booking !== true)) return clear();
      if (joining) return activate({
        business: data.business.slug, generation: window.BusinessContext?.generation,
        platform: data.authorization === 'platform-root',
      });
      const points = data.features.points === true && capabilities.memberGrantOptions?.points === true;
      activate({
        business: data.business.slug, generation: window.BusinessContext?.generation,
        platform: data.authorization === 'platform-root', points,
        serviceTime: capabilities.memberGrantOptions?.serviceTime === true,
        cards: points && Array.isArray(data.cards) ? data.cards : [],
      });
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initMemberWorkspaceTabs, { once: true });
  } else {
    initMemberWorkspaceTabs();
  }
})();
