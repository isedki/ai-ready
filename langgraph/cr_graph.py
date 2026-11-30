"""Contrôleur de comptes rendus (CR) Atos / Inetum — étape 1 du tutoriel LangGraph.

Flux : charger -> extraire -> verifier -(échec, ≤ 2 reprises)-> extraire
                                       -(ok)-> comparer -> decider -(alerte)-> valider (pause) -> ecrire
                                                                  -(silence)-> ecrire

Les CR sont des fichiers texte HORS du dépôt (variable CR_DATA_DIR). Aucun envoi.
"""
from __future__ import annotations

import json
import operator
from typing import Annotated, Callable, TypedDict

from langgraph.graph import END, START, StateGraph
from langgraph.types import interrupt

MAX_REPRISES = 2


# --------------------------------------------------------------------------- état
class Chiffre(TypedDict):
    nom: str          # ex. "bloques"
    valeur: float
    citation: str     # extrait EXACT du CR qui prouve la valeur


class Etat(TypedDict, total=False):
    texte: str                       # CR du jour
    texte_veille: str                # CR précédent (peut être vide)
    chiffres: list[Chiffre]
    chiffres_veille: list[Chiffre]
    rejets: list[str]                # chiffres dont la citation n'est pas dans le CR
    reprises: int
    ecarts: list[dict]
    alerte: str | None
    decision_issam: str | None
    journal: Annotated[list[str], operator.add]   # réducteur : chaque nœud AJOUTE des lignes


Extracteur = Callable[[str, list[str]], list[Chiffre]]   # (texte, rejets précédents) -> chiffres


# --------------------------------------------------------------------------- nœuds
def construire(extracteur: Extracteur, seuils: dict[str, float]):
    """Construit le graphe. `extracteur` = le seul endroit où un modèle intervient."""

    def extraire(etat: Etat) -> dict:
        chiffres = extracteur(etat["texte"], etat.get("rejets", []))
        veille = etat.get("chiffres_veille")
        if veille is None and etat.get("texte_veille"):
            veille = extracteur(etat["texte_veille"], [])
        return {"chiffres": chiffres, "chiffres_veille": veille or [],
                "journal": [f"extraire : {len(chiffres)} chiffres"]}

    def verifier(etat: Etat) -> dict:
        # Vérification SANS modèle : la citation doit exister mot pour mot dans le CR.
        rejets = [c["nom"] for c in etat["chiffres"] if c["citation"] not in etat["texte"]]
        return {"rejets": rejets, "reprises": etat.get("reprises", 0) + (1 if rejets else 0),
                "journal": [f"verifier : {len(rejets)} rejet(s) {rejets}"]}

    def apres_verification(etat: Etat) -> str:
        if not etat["rejets"]:
            return "comparer"
        if etat["reprises"] <= MAX_REPRISES:
            return "extraire"            # boucle : on redemande, en signalant les rejets
        return "comparer"                # on abandonne les chiffres non prouvés

    def comparer(etat: Etat) -> dict:
        prouves = [c for c in etat["chiffres"] if c["nom"] not in etat.get("rejets", [])]
        hier = {c["nom"]: c["valeur"] for c in etat.get("chiffres_veille", [])}
        ecarts = [{"nom": c["nom"], "hier": hier.get(c["nom"]), "aujourdhui": c["valeur"],
                   "delta": None if c["nom"] not in hier else c["valeur"] - hier[c["nom"]]}
                  for c in prouves]
        return {"chiffres": prouves, "ecarts": ecarts, "journal": [f"comparer : {len(ecarts)} écarts"]}

    def decider(etat: Etat) -> dict:
        depasse = [e for e in etat["ecarts"]
                   if e["delta"] is not None and e["nom"] in seuils and e["delta"] >= seuils[e["nom"]]]
        alerte = "; ".join(f"{e['nom']} +{e['delta']:g} (hier {e['hier']:g})" for e in depasse) or None
        return {"alerte": alerte, "journal": [f"decider : {'ALERTE ' + alerte if alerte else 'silence'}"]}

    def valider(etat: Etat) -> dict:
        # interrupt() met le graphe en PAUSE ; il reprend avec Command(resume=...).
        reponse = interrupt({"question": "Alerte à confirmer ?", "alerte": etat["alerte"]})
        return {"decision_issam": reponse, "journal": [f"valider : {reponse}"]}

    def ecrire(etat: Etat) -> dict:
        return {"journal": ["ecrire : digest prêt"]}

    g = StateGraph(Etat)
    for nom, f in [("extraire", extraire), ("verifier", verifier), ("comparer", comparer),
                   ("decider", decider), ("valider", valider), ("ecrire", ecrire)]:
        g.add_node(nom, f)
    g.add_edge(START, "extraire")
    g.add_edge("extraire", "verifier")
    g.add_conditional_edges("verifier", apres_verification, ["extraire", "comparer"])
    g.add_edge("comparer", "decider")
    g.add_conditional_edges("decider", lambda e: "valider" if e["alerte"] else "ecrire", ["valider", "ecrire"])
    g.add_edge("valider", "ecrire")
    g.add_edge("ecrire", END)
    return g


# --------------------------------------------------------------------------- extracteur Claude
def extracteur_claude(model: str = "claude-sonnet-5-5") -> Extracteur:
    """Extracteur réel (appel payant). Nécessite la clé API Anthropic."""
    from langchain_anthropic import ChatAnthropic
    from pydantic import BaseModel

    class C(BaseModel):
        nom: str
        valeur: float
        citation: str

    class Sortie(BaseModel):
        chiffres: list[C]

    llm = ChatAnthropic(model=model, max_tokens=2000).with_structured_output(Sortie)

    def f(texte: str, rejets: list[str]) -> list[Chiffre]:
        consigne = ("Extrais les indicateurs chiffrés de ce compte rendu (tests exécutés, ok, ko, bloqués, "
                    "anomalies ouvertes, avancement %). Noms courts en minuscules sans accent. Pour chacun, "
                    "`citation` = extrait recopié EXACTEMENT du texte, caractère pour caractère.")
        if rejets:
            consigne += f" Ta réponse précédente avait des citations introuvables pour : {rejets}. Recopie-les exactement."
        out = llm.invoke([("system", consigne), ("user", texte)])
        return [c.model_dump() for c in out.chiffres]

    return f


if __name__ == "__main__":
    print(json.dumps({"noeuds": list(construire(lambda t, r: [], {}).compile().get_graph().nodes)}, ensure_ascii=False))
