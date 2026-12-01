"""Le contrôleur de CR (cr_graph.py) branché sur un extracteur simple, sans modèle, pour LangGraph Studio.

Dans Studio, choisir « controle_cr » et donner en entrée, par exemple :
  {"texte": "S48 : executes 830, bloques 126.", "texte_veille": "S48 : executes 673, bloques 84."}
bloques passe de 84 à 126 (+42, seuil 30) : le graphe s'arrête à « valider » et attend une réponse.
"""
import re

from cr_graph import construire


def extracteur_simple(texte, rejets):
    """Cherche « nom nombre » dans le texte ; la citation est le morceau exact trouvé."""
    return [{"nom": m.group(1), "valeur": float(m.group(2)), "citation": m.group(0)}
            for m in re.finditer(r"(executes|bloques|ko|ok)\s+(\d+)", texte)]


graph = construire(extracteur_simple, {"bloques": 30}).compile()
