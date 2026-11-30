# LangGraph : contrôleur de comptes rendus Atos / Inetum

Tutoriel en étapes. Étape 1 : le graphe, la boucle de vérification, la pause pour validation.

```
charger → extraire → verifier ─ rejets (≤ 2 reprises) → extraire
                              └ ok → comparer → decider ─ alerte → valider (pause) → ecrire
                                                       └ silence ──────────────────→ ecrire
```

- `cr_graph.py` : le graphe. Seul `extracteur_claude` appelle un modèle (payant).
- `test_cr_graph.py` : 4 tests avec un extracteur factice, sans coût.

```
pip install -r requirements.txt
python3 -m pytest -q
```

Règles : les CR sont des données inwi confidentielles, gardées hors du dépôt
(variable `CR_DATA_DIR`). Pas de LangSmith : les traces restent locales.
