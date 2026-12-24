echo(nothing); mystery(); echo(ghost(1)); cube([1, 2]); echo(1 + "a", [1] + 2, -"x", len(3), undef.x, [1][5]);
module m(a) { cube(a); } m(b = 2); m(1, 2); a = 1; a = 2; echo(a); echo(max("a"), sin("x"), sin(1, 2), norm(3), cross([1], [2]));
children(); for (i = [5:1]) cube(i); translate("x") cube(1); rotate("y") cube(1); linear_extrude(1) { polygon(3); square([1, 2, 3]); } use_me = import; roof() square(1);
