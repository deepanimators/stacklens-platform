"""
Shared model loader for StackLens AI Python Services
Prevents redundant loading of expensive Sentence Transformer models
"""
import logging
from sentence_transformers import SentenceTransformer

logger = logging.getLogger(__name__)

# Global cache for models
_models = {}

def get_model(model_name: str = 'all-MiniLM-L6-v2'):
    """Lazy model loader with caching"""
    if model_name not in _models:
        try:
            logger.info(f"🚀 Initializing model: {model_name}...")
            _models[model_name] = SentenceTransformer(model_name)
            logger.info(f"✅ Model {model_name} loaded successfully")
        except Exception as e:
            logger.error(f"❌ Failed to load model {model_name}: {e}")
            if model_name != 'all-MiniLM-L6-v2':
                logger.info("🔄 Attempting to load smaller fallback model: all-MiniLM-L6-v2")
                return get_model('all-MiniLM-L6-v2')
            return None
    return _models[model_name]
