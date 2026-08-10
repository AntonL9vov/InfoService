from fastapi import APIRouter, Depends

from src.infoservice.web.dependencies import get_authenticated_context

from .bootstrap import router as bootstrap_router


api_router = APIRouter(prefix="/api/v1", dependencies=[Depends(get_authenticated_context)])
api_router.include_router(bootstrap_router)
