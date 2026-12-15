/**
 * SettingsPage.tsx —— 设置页容器（design.md §5 v1.1，四分区）。
 *
 * 职责：
 *  - 主区页面（AppShell 按 uiStore.settingsOpen 渲染；左侧导航常驻可切换，无关闭按钮）；
 *  - 头部：标题；
 *  - 分区（§5 v1.3）：模型与思考（本地偏好；外观已迁至顶栏常驻控件）、
 *    提供商渠道（admin API）、插件管理（admin API）；
 *  - v1.24：设置页不再包含积分分区（积分与倍率在左侧导航的独立页面，
 *    admin 的充值/调倍率也在该页面内）。
 *  - v1.2 权限分流：tenant.role=user → 渠道/插件两个管理分区整体隐藏
 *    （强制力在后端 /admin/* 403，此处仅 UX）；admin → 可见且分区标题带
 *    「管理员」徽标。
 * Props 契约：无 props（数据来自 uiStore/appStore/api）。
 * 失败行为：渠道/插件加载失败 → 分区内联错误条 + 重试；不影响其他分区。
 */
import { useAppStore } from '../../store/appStore';
import { useTranslate } from '../../i18n';
import { parseTenantRole } from '../../types/domain';
import { ModelThinkingSection } from './ModelThinkingSection';
import { ChannelsSection } from './ChannelsSection';
import { PluginsSection } from './PluginsSection';
import { NodesSection } from './NodesSection';
import { MyChannelsSection } from './MyChannelsSection';

export function SettingsPage(): JSX.Element {
  const t = useTranslate();
  // v1.2：role 决定管理分区可见性（缺失/畸形按 user 降级——最保守）
  const tenant = useAppStore((s) => s.tenant);
  const isAdmin = parseTenantRole(tenant?.role) === 'admin';

  return (
    <section className="settings-page" data-testid="settings-page" aria-label={t('settings.title')}>
      <div className="settings-page__inner">
        <header className="settings-page__header">
          <h2 className="settings-page__title">{t('settings.title')}</h2>
        </header>

        <ModelThinkingSection />
        {isAdmin ? <ChannelsSection adminBadge /> : <MyChannelsSection />}
        {/* 服务器/计算节点管理仅管理员可见（普通用户不再配置自己的服务器） */}
        {isAdmin ? <NodesSection adminBadge /> : null}
        {isAdmin ? <PluginsSection adminBadge /> : null}
      </div>
    </section>
  );
}
