use <more.scad>
secret = 42; size = 3;
function twice(x) = x * 2;
module peg() { cylinder(r = size, h = secret / 10, $fn = 6); }
module counted(n) { for (i = [0:n-1]) translate([i * 4, 0, 0]) tiny(); }
cube(100);
