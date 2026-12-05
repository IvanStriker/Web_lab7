# ЛР 7

## QWEN3
В папку qwen_embeddings/models/qwen3-embedding-0.6B-int8 поместите файл model_int8.onnx, переименовав в model.onnx.

Файл model_int8.onnx взять отсюда:
https://huggingface.co/onnx-community/Qwen3-Embedding-0.6B-ONNX/tree/main

## env
Скопируйте .env.example в .env и поменяйте ключи

## Запуск
```bash
docker compose up --build -d
```