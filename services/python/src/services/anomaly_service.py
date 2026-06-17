from fastapi import FastAPI, Request
from src.services.model_loader import get_model
from sklearn.ensemble import IsolationForest
import numpy as np

app = FastAPI()

def get_model_wrapper():
    return get_model('sentence-transformers/all-MiniLM-L6-v2')

anomaly_model = IsolationForest(contamination=0.05, random_state=42)

@app.post("/fit-anomaly")
async def fit_anomaly(request: Request):
    data = await request.json()
    sentences = data["sentences"]
    current_model = get_model_wrapper()
    embeddings = current_model.encode(sentences)
    anomaly_model.fit(embeddings)
    return {"status": "model trained"}

@app.post("/detect-anomaly")
async def detect_anomaly(request: Request):
    data = await request.json()
    sentences = data["sentences"]
    current_model = get_model_wrapper()
    embeddings = current_model.encode(sentences)
    preds = anomaly_model.predict(embeddings)
    return {"anomaly_labels": preds.tolist()}
