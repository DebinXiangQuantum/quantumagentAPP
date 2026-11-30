/**
 * SettingsPage.tsx —— 设置页容器（design.md §5 v1.1，四分区）。
 *
 * 职责：
 *  - 覆盖侧栏+对话区（AppShell 条件渲染；检查器保留在右列）；
 *  - 头部：标题 + 关闭按钮（uiStore.closeSettings）；
 *  - 分区（§5 v1.3）：模型与思考（本地偏好；外观已迁至顶栏常驻控件）、
 *    提供商渠道（admin API）、插件管理（admin API）；
 *  - v1.2 权限分流：tenant.role=user → 渠道/插件两个管理分区整体隐藏
 *    （强制力在后端 /admin/* 403，此处仅 UX）；admin → 可见且分区标题带
 *    「管理员」徽标。
 * Props 契约：无 props（数据来自 uiStore/appStore/api）。
 * 失败行为：渠道/插件加载失败 → 分区内联错误条 + 重试；不影响其他分区。
 */
import { useUiStore } from '../../store/uiStore';
import { useAppStore } from '../../store/appStore';
import { useTranslate } from '../../i18n';
import { parseTenantRole } from '../../types/domain';
import { ModelThinkingSection } from './ModelThinkingSection';
import { ChannelsSection } from './ChannelsSection';
import { PluginsSection } from './PluginsSection';
import { NodesSection } from './NodesSection';
import { MyChannelsSection } from './MyChannelsSection';
import { MyNodesSection } from './MyNodesSection';
import { CreditsSection } from './CreditsSection';

export function SettingsPage(): JSX.Element {
  const t = useTranslate();
  const closeSettings = useUiStore((s) => s.closeSettings);
  // v1.2：role 决定管理分区可见性（缺失/畸形按 user 降级——最保守）
  const tenant = useAppStore((s) => s.tenant);
  const isAdmin = parseTenantRole(tenant?.role) === 'admin';

  return (
    <section className="settings-page" data-testid="settings-page" aria-label={t('settings.title')}>
      <div className="settings-page__inner">
        <header className="settings-page__header">
          <h2 className="settings-page__title">{t('settings.title')}</h2>
          <button
            type="button"
            className="btn btn--sm"
            onClick={closeSettings}
            aria-label={t('settings.close')}
            data-testid="close-settings"
          >
            ✕ {t('settings.close')}
          </button>
        </header>

        <CreditsSection admin={isAdmin} />
        <ModelThinkingSection />
        {isAdmin ? <ChannelsSection adminBadge /> : <MyChannelsSection />}
        {isAdmin ? <NodesSection adminBadge /> : <MyNodesSection />}
        {isAdmin ? <PluginsSection adminBadge /> : null}
      </div>
    </section>
  );
}
