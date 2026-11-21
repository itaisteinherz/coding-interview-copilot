# Top-k frequent elements

Import this file on the Options page under **Question packs**, then pick it on the panel's **Setup** tab.
Text before the first `##` section is ignored.
A file can hold several problems: start each one with its own `# Title` line.

## Problem

Given an integer array `nums` and an integer `k`, return the `k` most frequent elements, in any order.
It is guaranteed that the answer is unique.

Example: `nums = [1, 1, 1, 2, 2, 3]`, `k = 2` returns `[1, 2]`.

Constraints: `1 <= len(nums) <= 10^5`, `1 <= k <=` the number of distinct elements.

## Reference solution

Count with a hash map, then keep a min-heap of size `k`: O(n log k) time, O(n) space.
Bucket sort by frequency reaches O(n).

```python
import heapq
from collections import Counter

def top_k_frequent(nums: list[int], k: int) -> list[int]:
    counts = Counter(nums)
    # A heap of size k keeps this O(n log k)
    return heapq.nlargest(k, counts.keys(), key=counts.get)
```

## Pitfalls

- Sorting all distinct elements by count (O(n log n)) when the candidate claims O(n log k).
- Pushing every element onto the heap without popping, so the heap grows to n.
- Returning counts or (count, value) pairs instead of the values.
- Ties at the k-th place broken inconsistently when the candidate drops the uniqueness guarantee.

## Hints

1. How would you count how often each value appears in one pass?
2. Do you need every element fully sorted, or only the top k?
3. What does a heap of size k give you? Which end do you pop?

## Scoring

1: No way to count frequencies, or returns the wrong kind of answer.
2: Counts correctly but picks the top k wrongly, or does not run.
3: Correct with a full sort, O(n log n); misses edge cases such as k equal to the number of distinct values.
4: Correct and explains its cost: a full sort, or a heap with minor issues, up to a heap of size k or bucket sort with clear names that states O(n log k) or O(n).
5: Optimal and idiomatic; discusses heap versus bucket sort and when each wins.

## Questions

- What is the time complexity of your solution, and where does it come from?
- How would the solution change if `nums` were a stream too large to hold in memory?
- When would bucket sort beat the heap, and what does it cost in space?
- How would you test this? Which inputs would you try first?
