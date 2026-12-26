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

    if (sidebarEl) {
      sidebarEl.innerHTML = `
        <a href="/" class="sidebar-brand">
          <div class="sidebar-logo">WA</div>
          <div class="sidebar-brand-text">
            <strong>TSI WhatsApp</strong>
            <span>Gateway Console</span>
          </div>
        </a>

        <nav class="sidebar-nav" aria-label="Menu Utama">
          <div>
            <div class="sidebar-group-title">Utama</div>
            <div class="sidebar-links">
              <a href="/" class="sidebar-link ${isActive('/')}">${ICONS.dashboard}<span>Dashboard</span></a>
              <a href="/chat" class="sidebar-link ${isActive('/chat')}">${ICONS.chat}<span>Chat Internal</span></a>
              <a href="/messages" class="sidebar-link ${isActive('/messages')}">${ICONS.messages}<span>Chat Log</span></a>
              <a href="/contacts" class="sidebar-link ${isActive('/contacts')}">${ICONS.contacts}<span>Contacts</span></a>
              <a href="/broadcast" class="sidebar-link ${isActive('/broadcast')}">${ICONS.broadcast}<span>Broadcast</span></a>
              <a href="/reports" class="sidebar-link ${isActive('/reports')}">${ICONS.reports}<span>Laporan</span></a>
              <a href="/api-keys" class="sidebar-link ${isActive('/api-keys')}">${ICONS.apikeys}<span>API Keys</span></a>
              <a href="/tarif" class="sidebar-link ${isActive('/tarif')}">${ICONS.tarif}<span>Tarif Langganan</span></a>
              <a href="/subscriptions" class="sidebar-link ${isActive('/subscriptions')}">${ICONS.subscriptions}<span>Langganan Saya</span></a>
              <a href="/billing" class="sidebar-link ${isActive('/billing')}">${ICONS.billing}<span>Billing</span></a>
            </div>
          </div>

          <div id="sidebarAdminGroup" class="hidden-by-role">
            <div class="sidebar-group-title">Administrasi</div>
            <div class="sidebar-links">
              <a href="/monitoring" id="sideNavMonitoring" class="sidebar-link ${isActive('/monitoring')}">${ICONS.monitoring}<span>Monitoring</span></a>
              <a href="/users" id="sideNavUsers" class="sidebar-link ${isActive('/users')}">${ICONS.users}<span>Manajemen User</span></a>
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
        const roleLabel = isSuperAdmin ? 'Super Admin' : user.role;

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

        if (isAdmin) {
          const adminGroup = document.getElementById('sidebarAdminGroup');
          if (adminGroup) adminGroup.classList.remove('hidden-by-role');
        }
        if (isSuperAdmin) {
          const settingsLink = document.getElementById('sideNavSettings');
          if (settingsLink) settingsLink.classList.remove('hidden-by-role');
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
