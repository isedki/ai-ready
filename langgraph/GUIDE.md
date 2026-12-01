# Maîtriser LangGraph sur ce projet, sans régression

Huit étapes. Chacune apprend une notion de LangGraph et livre un morceau utile.
On ne passe à la suivante que quand le critère « fini quand » est rempli.

## Les 5 règles qui évitent les régressions

1. **Rien ne touche la chaîne en service** (Veilles, contrôle des demandes directes, Suivi 7h47) tant qu'un module n'a pas passé son évaluation. Tout ce qui est construit ici tourne à côté, en lecture seule.
2. **Mode ombre avant bascule** : un nouveau module tourne 3 jours en parallèle de l'existant. On compare les deux sorties sur les mêmes mails. On ne remplace l'existant que s'il fait au moins aussi bien.
3. **Tests sans modèle d'abord** : chaque graphe se teste avec un modèle factice (gratuit, instantané). Le vrai modèle ne sert qu'à l'évaluation.
4. **Un jeu de questions fixe** (`eval/`) : toute modification relance la même évaluation. Le score ne doit jamais baisser.
5. **Données inwi hors du dépôt** : mails, CR et bases restent sur le Mac (variables `CR_DATA_DIR`, `COPILOTE_DB`). Le dépôt ne contient que du code et des exemples inventés.

## Étape 0 · Installer et lancer ce qui existe (5 min, 0 $)

Une seule commande, depuis le dossier du dépôt, quelle que soit la branche en cours :

```
bash scripts/mac.sh langgraph
```

Elle récupère `langgraph/`, crée l'environnement Python, installe les paquets et lance les tests. Elle finit par OK ou ECHEC.

**Fini quand** : la dernière ligne est « OK : langgraph installé, 4 passed ».

## Étape 1 · L'état, les nœuds, les arêtes (1 h, 0 $)

Lire `cr_graph.py` du haut vers le bas.

- **État** (`Etat`) : un dictionnaire typé que chaque nœud lit et complète. Un nœud renvoie seulement les champs qu'il change.
- **Réducteur** (`journal: Annotated[list, operator.add]`) : au lieu de remplacer la valeur, LangGraph ajoute. C'est ainsi qu'on garde une trace de chaque étape.
- **Arêtes** : `add_edge` pour un chemin fixe, `add_conditional_edges` pour un choix.

Exercice : ajouter un nœud `compter` après `extraire`, qui écrit dans le journal le nombre de chiffres extraits. Ajouter un test.

**Fini quand** : 5 tests passent.

## Étape 2 · Boucles et vérification sans modèle (1 h, 0 $)

Le nœud `verifier` contrôle que chaque citation existe mot pour mot dans le texte, sans appeler de modèle. S'il y a des rejets, le graphe repart vers `extraire`, 2 fois au plus.

C'est le cœur de l'anti-hallucination : **un modèle propose, du code vérifie**.

Exercice : faire échouer exprès le faux extracteur (une citation inventée). Vérifier dans le test que le graphe reprend, puis s'arrête au bout de 2 reprises.

**Fini quand** : un test couvre la boucle et sa limite.

## Étape 3 · Pause pour validation et reprise (1 h, 0 $)

- `interrupt()` arrête le graphe et attend une décision humaine.
- Un **checkpointer** garde l'état pour reprendre plus tard. On utilise `SqliteSaver`, un fichier local hors du dépôt.

Exercice : lancer le graphe sur un CR d'exemple jusqu'à la pause, fermer Python, le relancer et reprendre avec la décision « ok ».

**Fini quand** : la reprise fonctionne après redémarrage.

## Étape 4 · Le jeu d'évaluation de la recherche (2 h, 0 $)

Avant tout RAG, on mesure. Créer `eval/questions.json` (hors dépôt si les réponses citent des données réelles) avec 30 questions réelles et, pour chacune, la source attendue (fil de mails, date).

- Prendre d'abord les **ratés connus**, par exemple « la MC X a-t-elle été validée, et par qui ? » quand la réponse était dans un historique de mail cité.
- Mélanger : questions par sigle (MGEN, A-0xx, IP), par personne, et reformulées (« qui gère les droits d'accès ? »).

```
npm run copilote -- eval eval/questions.json
```

**Fini quand** : on a un score de départ, par exemple « la bonne source est dans les 10 premiers résultats pour 21 questions sur 30 ».

## Étape 5 · La recherche comme outil LangGraph (2 h, 0 $)

Envelopper la recherche existante (`npm run copilote -- search`) dans une fonction Python, `outils.py`. On ne la réécrit pas en Python : on l'appelle.

Puis construire le graphe **Répondeur sourcé** :

```
question → chercher → verifier_sources ─ rien de pertinent → « pas de trace écrite »
                                       └ sources ok → repondre → verifier_citations ─ citation absente → repondre (≤ 2)
                                                                                   └ ok → fin
```

- `verifier_sources` : code simple, sans modèle (mots de la question présents, date plausible).
- `verifier_citations` : chaque phrase de la réponse cite une source, et la citation existe dans le passage. C'est la même idée qu'à l'étape 2.

Tests avec un modèle factice.

**Fini quand** : les tests passent et le graphe répond « pas de trace écrite » quand rien n'est trouvé.

## Étape 6 · Améliorer la recherche, mesure à l'appui (sur le Mac, environ 1 h de calcul, 0 $)

1. Calculer les vecteurs en local, sans qu'aucun texte ne sorte du Mac :
   ```
   npm install @huggingface/transformers
   COPILOTE_EMBEDDINGS=local npm run copilote -- embed
   ```
2. Relancer l'évaluation de l'étape 4 avec `COPILOTE_EMBEDDINGS=local`.
3. Garder la recherche hybride (mots-clés plus sens) seulement si le score monte.

**Fini quand** : le score est noté avant et après, et le choix est fait sur ces chiffres.

## Étape 7 · Premier module utile : le relecteur de brouillons (3 h, environ 2 $ d'essais)

C'est le problème qui coûte le plus aujourd'hui : brouillons manqués, style robotique, mauvais destinataires.

```
brouillon + mail reçu → controles_code → controle_style (modèle) → verdict
```

- **`controles_code`, sans modèle** :
  - adresses présentes dans l'annuaire ou dans l'en-tête reçu ;
  - Cc du coordinateur ;
  - aucun numéro de téléphone, aucune URL complète ;
  - pas de « en retard », de « relance », de « → » ;
  - 6 lignes au plus.
- **`controle_style`, avec le modèle** : comparer au style réel du coordinateur, avec des exemples tirés de ses envois. Le modèle répond « ok » ou propose une version corrigée.
- **Évaluation** : 20 brouillons passés et ce que le coordinateur en a fait (envoyé tel quel, retouché, réécrit). Le relecteur doit signaler ceux qu'il a réécrits.

**Mode ombre** : chaque soir, le relecteur passe sur les brouillons du jour et écrit son avis dans un fichier, sans rien modifier. Le coordinateur compare pendant 3 jours.

**Fini quand** : le relecteur repère au moins 80 % des brouillons que le coordinateur a réécrits, avec peu de fausses alertes.

## Étape 8 · Deuxième module : les demandes directes en graphe (3 h, environ 3 $ d'essais)

Refaire en LangGraph le contrôle horaire des demandes directes :

```
mails → trier (code puis modèle) → deja_traite (code) → rediger → relecteur (étape 7) → notifier
```

Le graphe est testé avec des mails d'exemple inventés, puis passe 3 jours en mode ombre à côté de la tâche actuelle, sans créer de brouillon : il écrit seulement ce qu'il aurait fait.

**Bascule** seulement si, sur ces 3 jours, il rate moins de demandes que la tâche actuelle. Le retour arrière reste prêt : l'ancienne tâche est désactivée, pas supprimée.

## Ce qu'il faut pour aller au bout

| Besoin | Quand | Coût |
|---|---|---|
| Python 3.11 et le dépôt sur le Mac | étape 0 | 0 $ |
| Base `data/copilote.sqlite` à jour | étapes 4 à 6 | 0 $ |
| Clé API Anthropic, gardée dans une variable d'environnement, jamais dans le code | étapes 7 et 8 | environ 5 $ d'essais |
| Pas de LangSmith : les traces restent locales | toujours | 0 $ |
