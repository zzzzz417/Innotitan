module check(n) { assert(n > 0, str("n must be positive, got ", n)); cube(n); }
check(3); check(-1); echo("unreachable");
