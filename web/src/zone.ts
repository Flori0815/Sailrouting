/** Zeiten gelten an Bord. Steht als erster Import, weil die Formate die Zone beim Laden festhalten */
process.env.TZ = process.env.TOERN_TZ ?? "Europe/Berlin";
