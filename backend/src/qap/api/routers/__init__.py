"""路由汇总（契约 §5 的全部端点）。"""

from fastapi import APIRouter

from qap.api import finance_sso  # v1.30：量子金融 SSO 会话

from qap.api.routers import (
    admin,
    agents,
    attachments,
    auth,
    billing,
    chemflow,
    conversations,
    events,
    hardware,
    health,
    models,
    studio,
    tasks,
    tenants,
)

#: 挂载到 /api/v1 的总路由
api_router = APIRouter(prefix="/api/v1")
api_router.include_router(health.router)
api_router.include_router(auth.router)
api_router.include_router(agents.router)
api_router.include_router(models.router)  # v1.3：任意角色可读的模型选择器列表
api_router.include_router(tenants.router)
api_router.include_router(conversations.router)
api_router.include_router(attachments.router)  # v1.3：上传 + raw（会话路径与独立路径）
api_router.include_router(tasks.router)
api_router.include_router(hardware.router)
api_router.include_router(chemflow.router)
api_router.include_router(studio.router)
api_router.include_router(events.router)
api_router.include_router(admin.router)
api_router.include_router(billing.router)
api_router.include_router(finance_sso.router)  # v1.30：量子金融 SSO 会话

__all__ = ["api_router"]
