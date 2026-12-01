"""Démo LangGraph en 40 lignes : trier un mail reçu, comme le contrôle « demandes directes ».

Lancer :  .venv/bin/python demo_triage.py
Aucun modèle, aucun coût : chaque case est une petite fonction Python.

Le graphe :
    lire ──> est_une_demande ? ── non ──> ignorer ──> fin
                               └─ oui ──> deja_traite ? ── oui ──> ignorer
                                                        └─ non ──> brouillon ──> validation (pause) ──> fin
"""
from typing import TypedDict

from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt


class Dossier(TypedDict, total=False):   # le « dossier » qui passe de case en case
    mail: dict
    demande: bool
    deja_traite: bool
    brouillon: str
    decision: str


def lire(d):            return {}  # ici on lirait Gmail ; la démo reçoit le mail tout fait
def est_une_demande(d): return {"demande": "?" in d["mail"]["texte"] and d["mail"]["pour_moi"]}
def deja_traite(d):     return {"deja_traite": d["mail"]["deja_repondu"]}
def brouillon(d):       return {"brouillon": f"Salam {d['mail']['de']},\n\nC'est noté, je regarde.\n\nMerci"}
def validation(d):      return {"decision": interrupt(d["brouillon"])}   # pause : un humain décide
def ignorer(d):         return {"decision": "rien à faire"}


g = StateGraph(Dossier)
for f in (lire, est_une_demande, deja_traite, brouillon, validation, ignorer):
    g.add_node(f.__name__, f)
g.add_edge(START, "lire")
g.add_edge("lire", "est_une_demande")
g.add_conditional_edges("est_une_demande", lambda d: "deja_traite" if d["demande"] else "ignorer")
g.add_conditional_edges("deja_traite", lambda d: "ignorer" if d["deja_traite"] else "brouillon")
g.add_edge("brouillon", "validation")
g.add_edge("validation", END)
g.add_edge("ignorer", END)
app = g.compile(checkpointer=InMemorySaver())   # le checkpointer garde le dossier pendant la pause
graph = g.compile()   # version pour LangGraph Studio (bash scripts/mac.sh studio) : le serveur fournit sa propre mémoire


def montrer(etape):
    for case, sortie in etape.items():
        if case == "__interrupt__":
            print("  PAUSE : brouillon à valider ->", sortie[0].value.replace("\n", " "))
        else:
            print(f"  case {case:16} -> {sortie or '(rien à ajouter au dossier)'}")


if __name__ == "__main__":
    mails = {
        "1": {"de": "Alice", "texte": "Peux-tu me débloquer stp ?", "pour_moi": True, "deja_repondu": False},
        "2": {"de": "Bruno", "texte": "Le flux est toujours KO ?", "pour_moi": True, "deja_repondu": True},
        "3": {"de": "Newsletter", "texte": "Nos offres du mois", "pour_moi": False, "deja_repondu": False},
    }
    for cle, mail in mails.items():
        cfg = {"configurable": {"thread_id": cle}}
        print(f"\n=== Mail de {mail['de']} : « {mail['texte']} »")
        for etape in app.stream({"mail": mail}, cfg, stream_mode="updates"):
            montrer(etape)
        if app.get_state(cfg).next:                     # le graphe attend une décision
            print("  ... en pause, j'envoie la décision « ok » ...")
            for etape in app.stream(Command(resume="ok"), cfg, stream_mode="updates"):
                montrer(etape)
