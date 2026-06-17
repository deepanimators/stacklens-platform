"""
StackLens AI - Unified Python Services Entry Point
Provides RAG, Vector Search, and ML capabilities
"""

# CRITICAL: Fix OpenMP library conflicts on macOS (BEFORE any imports)
# FAISS, PyTorch, NumPy, SciPy, scikit-learn each load their own libomp.dylib
# This causes segmentation faults (SIGSEGV) in __kmp_suspend_64 / __kmp_fork_barrier
import os
os.environ['KMP_DUPLICATE_LIB_OK'] = 'TRUE'
os.environ['OMP_NUM_THREADS'] = '1'
os.environ['MKL_NUM_THREADS'] = '1'
os.environ['OPENBLAS_NUM_THREADS'] = '1'
os.environ['VECLIB_MAXIMUM_THREADS'] = '1'
os.environ['NUMEXPR_NUM_THREADS'] = '1'

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from typing import Dict, Any
import logging
from contextlib import asynccontextmanager

# Configure logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# Import service routers
try:
    from src.services.vector_db_service import app as vector_app
    from src.services.enhanced_vector_db_service import app as enhanced_vector_app
    from src.services.enhanced_vector_db_service import lifespan as enhanced_lifespan
    logger.info("✅ Vector DB services loaded")
except ImportError as e:
    logger.warning(f"⚠️  Could not load vector services: {e}")
    vector_app = None
    enhanced_vector_app = None
    enhanced_lifespan = None

@asynccontextmanager
async def unified_lifespan(app: FastAPI):
    """Unified lifespan for all services"""
    print(f"📍 📍 📍 unified_lifespan called. enhanced_lifespan is: {enhanced_lifespan}", flush=True)
    logger.info(f"📍 unified_lifespan called. enhanced_lifespan is: {enhanced_lifespan}")
    if enhanced_lifespan:
        print("🚀 🚀 🚀 Triggering enhanced vector service lifespan...", flush=True)
        logger.info("🚀 Triggering enhanced vector service lifespan...")
        try:
            async with enhanced_lifespan(app):
                print("✅ ✅ ✅ Enhanced vector service lifespan context active", flush=True)
                logger.info("✅ Enhanced vector service lifespan context active")
                yield
        except Exception as e:
            print(f"❌ ❌ ❌ Error in enhanced_lifespan: {e}", flush=True)
            logger.error(f"❌ Error in enhanced_lifespan: {e}")
            yield
    else:
        print("⚠️ ⚠️ ⚠️ No enhanced_lifespan found, yielding directly", flush=True)
        logger.warning("⚠️ No enhanced_lifespan found, yielding directly")
        yield

# Create FastAPI app with unified lifespan
app = FastAPI(
    title="StackLens AI Python Services",
    description="RAG, Vector Search, and ML capabilities for error analysis",
    version="1.0.0",
    lifespan=unified_lifespan
)

@app.on_event("startup")
async def startup_event():
    """Fallback startup event"""
    print("🔥 🔥 🔥 startup_event triggered (on_event)", flush=True)
    logger.info("🔥 startup_event triggered (on_event)")
    if enhanced_lifespan:
        logger.info("🚀 Manually initializing model via startup_event...")
        # We can't use 'async with' easily here since it's a generator
        # but we can try to call the model loading directly if needed
        # For now, let's just see if this triggers


# Configure CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.get("/")
async def root():
    """Root endpoint"""
    return {
        "service": "StackLens AI Python Services",
        "status": "running",
        "version": "1.0.0",
        "services": {
            "vector_db": "available" if vector_app else "unavailable",
            "enhanced_vector": "available" if enhanced_vector_app else "unavailable",
        }
    }

@app.get("/health")
async def health():
    """Health check endpoint"""
    return {
        "status": "healthy",
        "service": "python-services",
        "uptime": "running"
    }

@app.get("/services")
async def list_services():
    """List available AI/ML services"""
    return {
        "available_services": [
            {
                "name": "Vector Database",
                "endpoint": "/vector/*",
                "status": "available" if vector_app else "unavailable",
                "description": "FAISS-based vector search for RAG"
            },
            {
                "name": "Enhanced Vector DB",
                "endpoint": "/enhanced-vector/*",
                "status": "available" if enhanced_vector_app else "unavailable",
                "description": "Advanced semantic search with embeddings"
            }
        ]
    }

# Mount sub-applications if available
if vector_app:
    app.mount("/vector", vector_app)
    logger.info("📦 Vector DB service mounted at /vector")

if enhanced_vector_app:
    app.mount("/enhanced-vector", enhanced_vector_app)
    logger.info("📦 Enhanced Vector DB service mounted at /enhanced-vector")

if __name__ == "__main__":
    import uvicorn
    
    port = int(os.getenv("PORT", "8001"))
    host = os.getenv("HOST", "0.0.0.0")
    
    logger.info(f"🚀 Starting StackLens AI Python Services on {host}:{port}")
    
    uvicorn.run(
        app,
        host=host,
        port=port,
        log_level="info",
        access_log=True
    )
