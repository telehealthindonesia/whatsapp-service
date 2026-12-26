(function () {
  const ICONS = {
    dashboard:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/></svg>',
    messages:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    chat:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>',
    contacts:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    broadcast:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/></svg>',
    reports:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><rect x="7" y="10" width="3" height="7" rx="1"/><rect x="12" y="6" width="3" height="11" rx="1"/><rect x="17" y="13" width="3" height="4" rx="1"/></svg>',
    apikeys:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21 2-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>',
    tarif:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>',
    vouchers:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M13 5v2"/><path d="M13 17v2"/><path d="M13 11v2"/></svg>',
    subscriptions:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/><line x1="6" y1="15" x2="10" y2="15"/></svg>',
    billing:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1-2-1z"/><line x1="8" y1="9" x2="16" y2="9"/><line x1="8" y1="13" x2="14" y2="13"/><line x1="8" y1="17" x2="12" y2="17"/></svg>',
    monitoring:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>',
    users:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" y1="8" x2="19" y2="14"/><line x1="22" y1="11" x2="16" y2="11"/></svg>',
    settings:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
    docs:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
    logout:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>',
    menu:
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="18" x2="21" y2="18"/></svg>',
  };

  function getInitials(name) {
    return (
      String(name || 'U')
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((p) => (p[0] || '').toUpperCase())
        .join('') || 'U'
    );
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  window.initAppLayout = async function initAppLayout(options = {}) {
    const pathname = window.location.pathname.replace(/\/+$/, '') || '/';

    const isActive = (path) => {
      if (pathname === path) return 'active';
      if (path !== '/' && pathname.startsWith(`${path}/`)) return 'active';
      if (path === '/billing' && pathname.startsWith('/invoices/')) return 'active';
      return '';
    };

    const sidebarEl = document.getElementById('appSidebar');
    const overlayEl = document.getElementById('sidebarOverlay');
    const topbarEl = document.getElementById('appTopbar');

    const SUPER_ADMIN_ONLY_PATHS = ['/monitoring', '/users', '/admin/subscriptions', '/vouchers', '/settings'];
    const SUBSCRIPTION_REQUIRED_PATHS = ['/', '/messages', '/broadcast', '/reports', '/api-keys'];
    const isAdminPage = SUPER_ADMIN_ONLY_PATHS.some(
      (p) => pathname === p || pathname.startsWith(`${p}/`)
    );
    const isSubscriptionRequiredPage = SUBSCRIPTION_REQUIRED_PATHS.some((p) =>
      p === '/' ? pathname === '/' : pathname === p || pathname.startsWith(`${p}/`)
    );
    const MODE_STORAGE_KEY = 'tsi_sidebar_mode';
    const ROLE_HINT_KEY = 'tsi_is_super_admin';
    const SUB_HINT_KEY = 'tsi_has_active_sub';

    const applySubscriptionVisibility = (hasActive, isSuperAdminFlag) => {
      const allowed = Boolean(isSuperAdminFlag || hasActive);
      try {
        localStorage.setItem(SUB_HINT_KEY, allowed ? '1' : '0');
      } catch {}

      if (sidebarEl) {
        sidebarEl.querySelectorAll('[data-requires-subscription="1"]').forEach((el) => {
          el.classList.toggle('hidden-by-subscription', !allowed);
        });

        const brandLink = document.getElementById('sidebarBrandLink');
        if (brandLink) {
          const currentMode = localStorage.getItem(MODE_STORAGE_KEY) || 'super_admin';
          if (!(isSuperAdminFlag && currentMode !== 'user')) {
            brandLink.setAttribute('href', allowed ? '/' : '/subscriptions');
          }
        }
      }
    };

    if (sidebarEl) {
      const hintSuper = localStorage.getItem(ROLE_HINT_KEY) === '1';
      const hintActiveSub = hintSuper || localStorage.getItem(SUB_HINT_KEY) === '1';
      const savedMode = localStorage.getItem(MODE_STORAGE_KEY) || 'super_admin';
      const preHideUserGroup = hintSuper && savedMode !== 'user';
      const subHiddenClass = hintActiveSub ? '' : 'hidden-by-subscription';
      const defaultBrandHref =
        hintSuper && savedMode !== 'user'
          ? '/monitoring'
          : hintActiveSub
            ? '/'
            : '/subscriptions';

      sidebarEl.innerHTML = `
        <a href="${defaultBrandHref}" class="sidebar-brand" id="sidebarBrandLink">
          <div class="sidebar-logo">WA</div>
          <div class="sidebar-brand-text">
            <strong>TSI WhatsApp</strong>
            <span id="sidebarBrandSub">${hintSuper && savedMode !== 'user' ? 'Super Admin Console' : 'Gateway Console'}</span>
          </div>
        </a>

        <div id="sidebarModeSwitcher" class="sidebar-mode-switcher ${hintSuper ? '' : 'hidden-by-role'}">
          <div class="sidebar-mode-track" role="tablist" aria-label="Mode Menu">
            <button type="button" class="sidebar-mode-btn ${savedMode !== 'user' ? 'active' : ''}" data-mode="super_admin" role="tab">Super Admin</button>
            <button type="button" class="sidebar-mode-btn ${savedMode === 'user' ? 'active' : ''}" data-mode="user" role="tab">Menu User</button>
          </div>
        </div>

        <nav class="sidebar-nav" aria-label="Menu Utama">
          <div id="sidebarUserGroup" class="${preHideUserGroup ? 'hidden-by-role' : ''}">
            <div class="sidebar-group-title">Menu User</div>
            <div class="sidebar-links">
              <a href="/" data-requires-subscription="1" class="sidebar-link ${subHiddenClass} ${isActive('/')}">${ICONS.dashboard}<span>Dashboard</span></a>
              <a href="/chat" class="sidebar-link ${isActive('/chat')}">${ICONS.chat}<span>Chat Internal</span></a>
              <a href="/messages" data-requires-subscription="1" class="sidebar-link ${subHiddenClass} ${isActive('/messages')}">${ICONS.messages}<span>Chat Log</span></a>
              <a href="/contacts" class="sidebar-link ${isActive('/contacts')}">${ICONS.contacts}<span>Contacts</span></a>
              <a href="/broadcast" data-requires-subscription="1" class="sidebar-link ${subHiddenClass} ${isActive('/broadcast')}">${ICONS.broadcast}<span>Broadcast</span></a>
              <a href="/reports" data-requires-subscription="1" class="sidebar-link ${subHiddenClass} ${isActive('/reports')}">${ICONS.reports}<span>Laporan</span></a>
              <a href="/api-keys" data-requires-subscription="1" class="sidebar-link ${subHiddenClass} ${isActive('/api-keys')}">${ICONS.apikeys}<span>API Keys</span></a>
              <a href="/tarif" class="sidebar-link ${isActive('/tarif')}">${ICONS.tarif}<span>Tarif Langganan</span></a>
              <a href="/subscriptions" class="sidebar-link ${isActive('/subscriptions')}">${ICONS.subscriptions}<span>Langganan Saya</span></a>
              <a href="/billing" class="sidebar-link ${isActive('/billing')}">${ICONS.billing}<span>Billing</span></a>
            </div>
          </div>

          <div id="sidebarAdminGroup" class="${hintSuper && savedMode !== 'user' ? '' : 'hidden-by-role'}">
            <div class="sidebar-group-title" id="sidebarAdminTitle">${hintSuper ? 'Super Admin' : 'Administrasi'}</div>
            <div class="sidebar-links">
              <a href="/monitoring" id="sideNavMonitoring" class="sidebar-link ${isActive('/monitoring')}">${ICONS.monitoring}<span>Monitoring</span></a>
              <a href="/users" id="sideNavUsers" class="sidebar-link ${isActive('/users')}">${ICONS.users}<span>Manajemen User</span></a>
              <a href="/admin/subscriptions" id="sideNavAdminSubscriptions" class="sidebar-link hidden-by-role ${isActive('/admin/subscriptions')}">${ICONS.subscriptions}<span>Manajemen Langganan</span></a>
              <a href="/tarif" id="sideNavAdminTarif" class="sidebar-link hidden-by-role ${isActive('/tarif')}">${ICONS.tarif}<span>Tarif Langganan</span></a>
              <a href="/vouchers" id="sideNavVouchers" class="sidebar-link hidden-by-role ${isActive('/vouchers')}">${ICONS.vouchers}<span>Manajemen Voucher</span></a>
              <a href="/settings" id="sideNavSettings" class="sidebar-link hidden-by-role ${isActive('/settings')}">${ICONS.settings}<span>Settings Admin</span></a>
            </div>
          </div>

          <div>
            <div class="sidebar-group-title">Developer</div>
            <div class="sidebar-links">
              <a href="/api-docs" target="_blank" class="sidebar-link">${ICONS.docs}<span>API Docs</span><span class="sidebar-link-ext">↗</span></a>
            </div>
          </div>
        </nav>

        <div class="sidebar-footer">
          <div class="sidebar-user">
            <div class="sidebar-avatar" id="sidebarAvatar">U</div>
            <div class="sidebar-user-meta">
              <div class="sidebar-user-name" id="sidebarUserName">Memuat akun...</div>
              <div class="sidebar-user-role" id="sidebarUserRole">-</div>
            </div>
          </div>
          <button type="button" class="sidebar-logout-btn" id="sidebarLogoutBtn">
            ${ICONS.logout}
            <span>Keluar</span>
          </button>
        </div>
      `;
    }

    if (topbarEl) {
      topbarEl.innerHTML = `
        <div class="topbar-left">
          <button type="button" class="sidebar-toggle-btn" id="sidebarToggleBtn" aria-label="Buka menu">
            ${ICONS.menu}
          </button>
          <div class="topbar-title">
            <h1 id="pageTitle">${escapeHtml(options.title || 'TSI WhatsApp Gateway')}</h1>
            <p id="pageSubtitle">${escapeHtml(options.subtitle || '')}</p>
          </div>
        </div>
        <div class="topbar-right" id="topbarRight">${options.rightHtml || ''}</div>
      `;
    }

    const closeDrawer = () => {
      if (sidebarEl) sidebarEl.classList.remove('open');
      if (overlayEl) overlayEl.classList.remove('open');
    };

    const toggleBtn = document.getElementById('sidebarToggleBtn');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        if (sidebarEl) sidebarEl.classList.toggle('open');
        if (overlayEl) overlayEl.classList.toggle('open');
      });
    }
    if (overlayEl) {
      overlayEl.addEventListener('click', closeDrawer);
    }

    const logoutBtn = document.getElementById('sidebarLogoutBtn');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', async () => {
        try {
          localStorage.removeItem(ROLE_HINT_KEY);
          localStorage.removeItem(MODE_STORAGE_KEY);
          localStorage.removeItem(SUB_HINT_KEY);
        } catch {}
        try {
          await fetch('/api/auth/logout', {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
          });
        } catch {}
        window.location.replace('/login?logged_out=1');
      });
    }

    try {
      const res = await fetch('/api/auth/session', { credentials: 'same-origin' });
      if (res.status === 401) {
        window.location.replace('/login');
        return null;
      }
      const body = await res.json();
      const user = body?.user || null;

      if (user) {
        const isAdmin = user.role === 'super_admin' || user.role === 'admin';
        const isSuperAdmin = user.role === 'super_admin';
        const hasActiveSubscription = isSuperAdmin || Boolean(body?.hasActiveSubscription);
        const roleLabel = isSuperAdmin ? 'Super Admin' : user.role;

        window.setAppLayoutSubscriptionState = (hasActive) => {
          applySubscriptionVisibility(Boolean(hasActive), isSuperAdmin);
        };
        applySubscriptionVisibility(hasActiveSubscription, isSuperAdmin);

        if (!hasActiveSubscription && isSubscriptionRequiredPage) {
          window.location.replace('/subscriptions');
          return null;
        }

        const nameEl = document.getElementById('sidebarUserName');
        const roleEl = document.getElementById('sidebarUserRole');
        const avatarEl = document.getElementById('sidebarAvatar');

        if (nameEl) nameEl.textContent = user.name || user.username || 'User';
        if (roleEl) roleEl.textContent = user.email ? `${roleLabel} · ${user.email}` : roleLabel;
        if (avatarEl) {
          if (user.avatarUrl) {
            avatarEl.outerHTML = `<img class="sidebar-avatar" id="sidebarAvatar" src="${escapeHtml(user.avatarUrl)}" alt="" referrerpolicy="no-referrer">`;
          } else {
            avatarEl.textContent = getInitials(user.name || user.username);
          }
        }

        const userGroup = document.getElementById('sidebarUserGroup');
        const adminGroup = document.getElementById('sidebarAdminGroup');
        const adminTitle = document.getElementById('sidebarAdminTitle');
        const switcherEl = document.getElementById('sidebarModeSwitcher');
        const brandLink = document.getElementById('sidebarBrandLink');
        const brandSub = document.getElementById('sidebarBrandSub');

        if (isSuperAdmin) {
          try {
            localStorage.setItem(ROLE_HINT_KEY, '1');
          } catch {}

          const settingsLink = document.getElementById('sideNavSettings');
          const vouchersLink = document.getElementById('sideNavVouchers');
          const adminTarifLink = document.getElementById('sideNavAdminTarif');
          const adminSubscriptionsLink = document.getElementById('sideNavAdminSubscriptions');
          if (settingsLink) settingsLink.classList.remove('hidden-by-role');
          if (vouchersLink) vouchersLink.classList.remove('hidden-by-role');
          if (adminTarifLink) adminTarifLink.classList.remove('hidden-by-role');
          if (adminSubscriptionsLink) adminSubscriptionsLink.classList.remove('hidden-by-role');
          if (adminTitle) adminTitle.textContent = 'Super Admin';
          if (switcherEl) switcherEl.classList.remove('hidden-by-role');

          const applySuperAdminMode = (mode) => {
            const normalized = mode === 'user' ? 'user' : 'super_admin';
            try {
              localStorage.setItem(MODE_STORAGE_KEY, normalized);
            } catch {}

            if (normalized === 'super_admin') {
              if (adminGroup) adminGroup.classList.remove('hidden-by-role');
              if (userGroup) userGroup.classList.add('hidden-by-role');
              if (brandLink) brandLink.setAttribute('href', '/monitoring');
              if (brandSub) brandSub.textContent = 'Super Admin Console';
            } else {
              if (userGroup) userGroup.classList.remove('hidden-by-role');
              if (adminGroup) adminGroup.classList.add('hidden-by-role');
              if (brandLink) brandLink.setAttribute('href', '/');
              if (brandSub) brandSub.textContent = 'Gateway Console';
            }

            if (switcherEl) {
              switcherEl.querySelectorAll('.sidebar-mode-btn').forEach((btn) => {
                btn.classList.toggle('active', btn.dataset.mode === normalized);
              });
            }
          };

          const initialMode = localStorage.getItem(MODE_STORAGE_KEY) || 'super_admin';
          applySuperAdminMode(initialMode);

          if (switcherEl) {
            switcherEl.addEventListener('click', (e) => {
              const btn = e.target.closest('.sidebar-mode-btn');
              if (!btn) return;
              const targetMode = btn.dataset.mode === 'user' ? 'user' : 'super_admin';
              applySuperAdminMode(targetMode);

              if (targetMode === 'super_admin' && !isAdminPage && pathname !== '/tarif') {
                window.location.href = '/monitoring';
              } else if (targetMode === 'user' && isAdminPage) {
                window.location.href = '/';
              }
            });
          }
        } else {
          try {
            localStorage.removeItem(ROLE_HINT_KEY);
          } catch {}
          if (switcherEl) switcherEl.classList.add('hidden-by-role');
          if (userGroup) userGroup.classList.remove('hidden-by-role');
          if (isAdmin && adminGroup) {
            adminGroup.classList.remove('hidden-by-role');
          } else if (adminGroup) {
            adminGroup.classList.add('hidden-by-role');
          }
        }

        // Kirim heartbeat kehadiran online agar user terlihat online di Chat Internal dari halaman mana pun
        const sendHeartbeat = () => {
          if (document.visibilityState === 'hidden') return;
          fetch('/api/chat/heartbeat', {
            method: 'POST',
            credentials: 'same-origin',
            keepalive: true,
          }).catch(() => {});
        };
        sendHeartbeat();
        setInterval(sendHeartbeat, 30000);
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') sendHeartbeat();
        });
      }

      return user;
    } catch {
      return null;
    }
  };
})();
