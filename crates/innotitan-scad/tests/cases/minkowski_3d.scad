minkowski(){cube([10,8,3]);cylinder(r=2,h=1,$fn=24);} translate([25,0,0]) minkowski(){difference(){cube(10);translate([3,3,-1])cube([4,4,12]);} sphere(1,$fn=8);}
