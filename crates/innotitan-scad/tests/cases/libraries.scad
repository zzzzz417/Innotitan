include <lib/base.scad>
use <lib/tools.scad>
width = 7;
box(); translate([20,0,0]) peg(); echo(twice(4), width, depth, secret);
echo(from_base(2)); translate([40,0,0]) counted(3);
