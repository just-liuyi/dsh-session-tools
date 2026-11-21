window.__ModuleLoader__.load({
  id: '@local/dsh-session-tools',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'sessionTools';
    const dicts = {
      en: { remove: 'Delete session', title: 'Delete this session?', unnamed: 'Untitled', body: '“{title}” and its conversation history will be permanently deleted. Running session activity will be stopped. Workspace files and other sessions will be kept.', cancel: 'Cancel', busy: 'Deleting…', failed: 'Could not delete the session. {reason}', success: 'Session deleted' },
      zh: { remove: '删除会话', title: '删除此会话？', unnamed: '未命名', body: '将永久删除“{title}”及其对话记录，并停止此会话正在运行的活动。工作区文件和其他会话会保留。', cancel: '取消', busy: '正在删除…', failed: '删除会话失败：{reason}', success: '会话已删除' },
    };
    function Trash() {
      return h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, 'aria-hidden': true },
        h('path', { d: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7M14 10v7', strokeLinecap: 'round', strokeLinejoin: 'round' }));
    }
    return {
      inject: ['slots', 'locale', 'contextMenus'],
      apply(ctx) {
        const menus = ctx.get('contextMenus');
        const locale = ctx.get('locale');
        const slots = ctx.get('slots');
        ctx.effect(() => locale.register(NS, dicts), 'session-tools: translations');
        const t = locale.bind(NS);
        let current = null;
        const listeners = new Set();
        const publish = value => { current = value; for (const listener of listeners) listener(); };
        const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
        const snapshot = () => current;
        function DeleteDialog() {
          const target = React.useSyncExternalStore(subscribe, snapshot, snapshot);
          React.useSyncExternalStore(listener => locale.subscribe(listener), () => locale.getLocale(), () => locale.getLocale());
          const dialog = React.useRef(null);
          const [busy, setBusy] = React.useState(false);
          const [error, setError] = React.useState('');
          const lastFocus = React.useRef(null);
          React.useEffect(() => {
            if (!target) return;
            setBusy(false); setError('');
            lastFocus.current = document.activeElement;
            dialog.current?.showModal();
            return () => { dialog.current?.close(); lastFocus.current?.isConnected && lastFocus.current.focus(); };
          }, [target]);
          if (!target) return null;
          const close = () => { if (!busy) publish(null); };
          async function remove() {
            if (busy) return;
            setBusy(true); setError('');
            try {
              const response = await fetch(new URL('./local-session-delete', document.baseURI), {
                method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sessionId: target.sessionId }),
              });
              const result = await response.json();
              if (!response.ok || !result.deleted) throw new Error(result.message || String(response.status));
              publish(null);
              menus.notify(t('success'), true);
            } catch (failure) {
              setError(t('failed', { reason: failure instanceof Error ? failure.message : String(failure) }));
            } finally { setBusy(false); }
          }
          return h('dialog', { ref: dialog, className: 'lst-dialog', 'aria-labelledby': 'lst-title', 'aria-describedby': 'lst-body', 'aria-busy': busy, onCancel: event => { event.preventDefault(); close(); } },
            h('style', null, '.lst-dialog{pointer-events:auto;box-sizing:border-box;width:min(440px,calc(100vw - 32px));padding:24px;border:1px solid var(--dsw-alias-border-l1);border-radius:16px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;box-shadow:0 16px 48px var(--dsw-alias-border-l2)}.lst-dialog::backdrop{background:var(--dsw-alias-bg-overlay);opacity:.65}.lst-dialog h2{font-size:18px;margin:0 0 12px}.lst-dialog p{font-size:14px;line-height:1.6;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary)}.lst-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:24px}.lst-actions button{font:inherit;font-size:14px;padding:8px 16px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);cursor:pointer}.lst-actions button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}.lst-actions button:disabled{opacity:.5;cursor:wait}.lst-actions .lst-danger{background:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-bg-base);border-color:var(--dsw-alias-state-error-primary)}.lst-dialog .lst-error{color:var(--dsw-alias-state-error-primary)}'),
            h('h2', { id: 'lst-title' }, t('title')),
            h('p', { id: 'lst-body' }, t('body', { title: target.displayTitle || t('unnamed') })),
            error && h('p', { className: 'lst-error', role: 'alert' }, error),
            h('div', { className: 'lst-actions' },
              h('button', { type: 'button', disabled: busy, autoFocus: true, onClick: close }, t('cancel')),
              h('button', { type: 'button', className: 'lst-danger', disabled: busy, onClick: remove }, t(busy ? 'busy' : 'remove'))));
        }
        slots.inject('shell.overlay', () => slots.register({ name: 'shell.overlay', id: 'local-session-tools-dialog', order: 900 }, DeleteDialog));
        slots.inject('contextMenu.icon', () => slots.register({ name: 'contextMenu.icon', key: 'local.session-delete' }, Trash));
        ctx.effect(() => menus.register({
          id: 'local.session-delete', target: 'session', order: 700,
          resolve(target) {
            return [{ id: 'delete', label: t('remove'), danger: true, separatorBefore: true, afterContent: true,
              icon: { key: 'local.session-delete' }, run: () => { if (!current) publish({ ...target }); } }];
          },
        }), 'session-tools: session menu');
        ctx.effect(() => () => { publish(null); listeners.clear(); }, 'session-tools: cleanup');
      },
    };
  },
});
