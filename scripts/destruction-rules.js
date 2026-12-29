export const DAMAGE_TYPES = [
    "acid", "bludgeoning", "cold", "fire", "force", "lightning", "necrotic",
    "piercing", "poison", "psychic", "radiant", "slashing", "thunder"
];

// The second field replaces a shape's Dexterity save. The third is a separate
// save against the rider, after damage and a failed shape save (if applicable).
export const BLAST_TYPES = {
    "form-breaking": ["bludgeoning", "str"],
    poison: ["poison", "con"],
    restraining: ["bludgeoning", "str"],
    spectral: ["slashing"],
    corrosive: ["acid"],
    physical: [["bludgeoning", "piercing", "slashing"]],
    beshadowed: ["cold"],
    ink: ["necrotic", "wis"],
    draining: ["necrotic", "con", "con"],
    necrotic: ["necrotic", "con"],
    psionic: ["psychic", "int"],
    "psychic-deluge": ["psychic", "int", "int"],
    degrading: ["force"],
    hindering: ["necrotic"],
    cursed: ["necrotic"],
    tribunal: ["radiant", "cha"],
    bewildering: ["psychic", "int"],
    shadow: [DAMAGE_TYPES, "int"],
    invigorating: ["radiant"],
    vivacity: ["radiant", "wis"],
    illuminating: ["radiant"],
    radiant: ["radiant"],
    charming: ["psychic", "cha", "cha"],
    frightful: ["psychic", "wis", "wis"],
    bludgeoning: ["bludgeoning", "str"],
    bramble: ["piercing", null, "dex"],
    drowning: ["cold", "con"],
    fire: ["fire", null, "dex"],
    "razor-wind": ["slashing", "con"],
    shrapnel: ["piercing"],
    confining: ["force", null, "str"],
    warding: ["bludgeoning"],
    gravity: ["force"],
    kinetic: ["force", null, "str"],
    entropic: ["necrotic", "con", "con"],
    slowing: ["force", "wis", "wis"],
    chromatic: [null],
    disrupting: ["force"],
    siphoning: ["psychic"],
    dismissing: ["force", "cha"],
    teleporting: ["force", null, "wis"],
    gale: ["thunder", "con"],
    ice: ["cold", "con"],
    lightning: ["lightning"],
    scorching: ["fire", "con"],
    thunder: ["thunder", "con", "con"],
    disintegrate: ["force"]
};

export const CHROMATIC_TYPES = ["acid", "cold", "fire", "lightning", "poison", "thunder"];
export const CHROMATIC_AUGMENTED = ["force", "necrotic", "psychic", "radiant"];
export const CHROMATIC_CHOICE = DAMAGE_TYPES.filter(type => !CHROMATIC_AUGMENTED.includes(type));

export function blastTier(level) {
    return Math.floor((level + 1) / 6) + 1;
}

export function damageDice(level, empowered) {
    return empowered ? 1 + Math.floor(level / 2) : blastTier(level);
}

export function getRider(type, augments) {
    const primary = augments.includes(0);
    let save = BLAST_TYPES[type]?.[2];
    let status;
    let duration = primary ? { seconds: 60, rounds: 10 } : { seconds: 6, rounds: 1 };
    let repeat;
    switch (type) {
        case "form-breaking": repeat = primary ? "str" : null; break;
        case "poison": status = "poisoned"; repeat = primary ? "con" : null; break;
        case "restraining": status = "grappled"; break;
        case "draining": if (primary) save = null; break;
        case "psychic-deluge": repeat = primary ? "int" : null; break;
        case "degrading":
        case "hindering": save = primary ? "con" : null; break;
        case "vivacity": save = primary ? "wis" : null; duration = { seconds: 6, rounds: 1 }; break;
        case "radiant": if (primary) status = "blinded"; duration = { seconds: 6, rounds: 1 }; break;
        case "charming": status = "charmed"; repeat = "cha"; break;
        case "frightful": status = "frightened"; repeat = primary ? "wis" : null; break;
        case "bramble": status = primary ? "restrained" : "grappled"; duration = {}; repeat = "dex"; break;
        case "fire": repeat = "dex"; duration = {}; break;
        case "kinetic": status = "prone"; duration = primary ? duration : {}; repeat = primary ? "str" : null; break;
        case "slowing":
            if (primary) status = "stunned";
            duration = { seconds: 6, rounds: 1 };
            break;
        case "dismissing": save = augments.includes(1) ? "cha" : null; break;
        case "ice": if (primary) { status = "restrained"; repeat = "str"; duration = null; } break;
        case "lightning":
            if (primary) { status = "stunned"; save = "con"; }
            duration = { seconds: 6, rounds: 1 };
            break;
        case "scorching": save = primary ? "con" : null; break;
        case "thunder":
            status = primary ? "stunned" : "deafened";
            duration = primary ? { seconds: 6, rounds: 1 } : { seconds: 60, rounds: 10 };
            break;
    }
    return { save, status, duration, repeat };
}

export const TARGETED_RIDERS = new Set(["radiant", "gravity", "warding"]);
