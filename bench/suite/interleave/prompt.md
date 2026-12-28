Three threads share an integer `x`, which starts at 0. Each thread runs this loop body twice: `t = x; t = t + 1; x = t;`, where `t` is private to the thread. Each of the three statements is atomic, and the threads may interleave in any way.

How many different interleavings of the 18 statements end with `x = 2`? Two interleavings differ if the order of threads in the sequence of 18 steps differs. Give one integer.
