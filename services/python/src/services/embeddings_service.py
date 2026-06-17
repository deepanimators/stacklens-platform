from fastapi import FastAPI, Request
from src.services.model_loader import get_model

app = FastAPI()

def get_model_wrapper():
    return get_model('sentence-transformers/all-MiniLM-L6-v2')


@app.post("/embed")
async def embed(request: Request):
    data = await request.json()
    sentences = data["sentences"]
    current_model = get_model_wrapper()
    embeddings = current_model.encode(sentences).tolist()
    return {"embeddings": embeddings}

@app.post("/cluster")
async def cluster(request: Request):
    data = await request.json()
    embeddings = np.array(data["embeddings"])
    n_clusters = data.get("n_clusters", 5)
    kmeans = KMeans(n_clusters=n_clusters, random_state=42).fit(embeddings)
    return {"labels": kmeans.labels_.tolist()}

@app.get("/health")
async def health():
    return {"status": "healthy", "model": "sentence-transformers/all-MiniLM-L6-v2"}

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8006)