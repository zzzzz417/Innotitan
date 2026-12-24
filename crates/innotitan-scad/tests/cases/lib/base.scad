width = 5; depth = width * 2;
module box() { cube([width, depth, 1]); }
function from_base(x) = x * depth;
