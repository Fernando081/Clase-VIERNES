# Entregable experimentación — Modelos locales y datos de una empresa

**Alumno:** Fernando Ortega · **Matrícula:** 2183330150 · **Grupo:** M

Cinco necesidades del ERP de Refacciones y Tractorepuestos Tampico (datos de prueba, base PostgreSQL local) resueltas con un modelo local (`qwen2.5-coder:7b` en Ollama 0.40.18, sólo CPU) en cuatro etapas: inicial, few-shot, RAG (BM25) y harness. Son 10 iteraciones por etapa, 200 en total.

| Necesidad | Inicial | Few-shot | RAG | Harness |
|---|---|---|---|---|
| N1 | 10 % | 100 % | 100 % | 100 % |
| N2 | 0 % | 0 % | 70 % | 70 % |
| N3 | 0 % | 0 % | 0 % | 0 % |
| N4 | 0 % | 0 % | 0 % | 0 % |
| N5 | 80 % | 100 % | 100 % | 100 % |
| Promedio | 18 % | 40 % | 54 % | 54 % |

## Contenido

- [`Entrega-final-LLM-ERP.zip`](Entrega-final-LLM-ERP.zip): la entrega completa en un archivo.
- [`Entrega-final-LLM-ERP/`](Entrega-final-LLM-ERP): el mismo contenido sin comprimir.
  - [`Entrega-final-LLM-ERP.pdf`](Entrega-final-LLM-ERP/Entrega-final-LLM-ERP.pdf): datos, configuración y matriz de resultados (2 páginas).
  - `necesidad_1.csv` a `necesidad_5.csv`: 40 filas cada uno.
  - `prompts_configuracion_codigo/`: prompts por etapa, configuración, fragmentos del RAG, código, una traza por iteración y la bitácora de la corrida.

Los nombres de clientes aparecen con seudónimos.

## Historial de la entrega

- **30/11/2026, 23:50:** se subió una versión parcial, porque en CPU cada iteración tarda unos 30 s. Esa versión tenía N1 completa (40 iteraciones) y sólo 1 o 2 iteraciones de N3, N4 y N5.
- **01/12/2026:** se completaron las 160 iteraciones que faltaban (N2 a N5) con el mismo código, modelo y prompts, y se reemplazó el zip. La versión parcial sigue en el historial de commits.
