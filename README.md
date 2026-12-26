# PawRunway

Care campaigns for rescue pets that only ask for the stage happening now. Built for the Kaggle hackathon *PetFinder.my - AI Fur Good*.

**Live demo:** https://pawrunway.geevarghesekthomas84.workers.dev

**Status:** the app works with a model trained on the real data. Scores are in `docs/validation.json`. Payments are simulated.

## Run it

```
npm install
npm run db
npm run dev
```

Open http://localhost:5210. Needs Node 22.19 or newer. Everything runs on this computer, including the database.

`npm test` runs the model and server tests. The server tests use a temporary database.

## Put it online

This needs your own Cloudflare account. The free plan is enough for a demo.

1. `npx wrangler login`
2. `npx wrangler d1 create pawrunway`, then copy the `database_id` it prints into `wrangler.jsonc`
3. `npx wrangler d1 migrations apply pawrunway --remote`
4. `npx wrangler deploy`

Keep it online through judging. Winners are expected around April 30, 2027.

## Train on the real data

1. Join the hackathon on Kaggle, accept the rules, and download `train.csv` and `breed_labels.csv` from the `petfinder-adoption-prediction` folder.
2. Put both in `data/`. Git ignores that folder. Never commit or share these files.
3. Run:

```
python ml/pipeline.py --data data
npm test
python ml/build_notebook.py
```

This rebuilds the model and writes the scores to `docs/validation.json`. `python ml/pipeline.py --synthetic` makes a placeholder from invented data instead, and the app then shows a yellow notice. Needs numpy, pandas and scikit-learn.

## Layout

- `ml/pipeline.py`: features, grouped validation, baselines, export
- `web/`: the app; the form's live estimate runs in the browser
- `server/worker.js`: stores campaigns, sets each ask, records test gifts
- `migrations/`: database tables
- `notebook/`: Kaggle notebook, generated from `ml/pipeline.py`
- `ml/estimate.py`: expected funds and costs per 1,000 users
- `docs/validation.json`: scores from the real training run

## Credits

Model data: PetFinder.my Adoption Prediction, from PetFinder.my. Demo pets are invented drawings. Code licence: MIT.
