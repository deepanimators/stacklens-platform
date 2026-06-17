from fastapi import FastAPI, Request
from src.services.model_loader import get_model
from sentence_transformers import util

app = FastAPI()

def get_model_wrapper():
    return get_model('all-MiniLM-L6-v2')

@app.post("/semantic-search")
async def semantic_search(request: Request):
    data = await request.json()
    query = data["query"]
    corpus = data["corpus"]
    current_model = get_model_wrapper()
    corpus_embeddings = current_model.encode(corpus, convert_to_tensor=True)
    query_embedding = current_model.encode(query, convert_to_tensor=True)
    hits = util.semantic_search(query_embedding, corpus_embeddings, top_k=5)[0]
    results = [{"corpus_id": hit["corpus_id"], "score": float(hit["score"])} for hit in hits]
    return {"results": results}
