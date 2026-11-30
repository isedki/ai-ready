"""Tests sans appel payant : un extracteur factice remplace Claude."""
import re

from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Command

from cr_graph import construire

HIER = "S48 : executes 673, bloques 84."
AUJ = "S48 : executes 830, bloques 126."


def factice(erreurs_avant_ok=0):
    appels = {"n": 0}

    def f(texte, rejets):
        appels["n"] += 1
        e = int(re.search(r"executes (\d+)", texte).group(1)); b = int(re.search(r"bloques (\d+)", texte).group(1))
        cit_b = f"bloques {b}" if appels["n"] > erreurs_avant_ok or texte == HIER else "bloqués 999"
        return [{"nom": "executes", "valeur": e, "citation": f"executes {e}"},
                {"nom": "bloques", "valeur": b, "citation": cit_b}]
    return f


def test_silence_sans_depassement():
    app = construire(factice(), {"bloques": 100}).compile()
    out = app.invoke({"texte": AUJ, "texte_veille": HIER})
    assert out["alerte"] is None and out["journal"][-1] == "ecrire : digest prêt"


def test_boucle_de_reprise_puis_ok():
    app = construire(factice(erreurs_avant_ok=1), {"bloques": 100}).compile()
    out = app.invoke({"texte": AUJ, "texte_veille": HIER})
    assert out["reprises"] == 1 and not out["rejets"]


def test_abandon_apres_deux_reprises():
    app = construire(factice(erreurs_avant_ok=99), {"bloques": 100}).compile()
    out = app.invoke({"texte": AUJ, "texte_veille": HIER})
    assert out["reprises"] == 3 and [c["nom"] for c in out["chiffres"]] == ["executes"]


def test_alerte_pause_puis_reprise():
    app = construire(factice(), {"bloques": 30}).compile(checkpointer=InMemorySaver())
    cfg = {"configurable": {"thread_id": "cr-2026-11-30"}}
    out = app.invoke({"texte": AUJ, "texte_veille": HIER}, cfg)
    assert "__interrupt__" in out                        # en pause, attend Issam
    assert app.get_state(cfg).next == ("valider",)
    out = app.invoke(Command(resume="oui"), cfg)         # reprise au même endroit
    assert out["decision_issam"] == "oui" and "bloques +42" in out["alerte"]
