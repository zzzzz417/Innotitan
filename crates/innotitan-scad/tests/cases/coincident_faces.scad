// 不同颜色的面完全重合：留下谁的颜色取决于合并的顺序。
color("red") difference() { cube([20, 14, 12]); translate([2, 2, 2]) cube([16, 10, 20]);
}
color("green") translate([0, 0, 2]) cube([16, 2, 8]);
color("blue") translate([2, 0, 4]) cube([2, 8, 8]); 
