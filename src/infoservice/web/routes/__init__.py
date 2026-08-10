from fastapi import APIRouter

from .bootstrap import router as bootstrap_router
from .credentials import router as credentials_router
from .reports import router as reports_router
from .sources import router as sources_router


api_router = APIRouter(prefix="/api/v1")
api_router.include_router(bootstrap_router)
api_router.include_router(credentials_router)
api_router.include_router(reports_router)
api_router.include_router(sources_router)
