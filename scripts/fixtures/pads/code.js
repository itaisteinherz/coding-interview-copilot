// The pad text shared by the fixtures: 40 lines, so lines 35-36 start below a 300px editor.
window.FIXTURE_CODE = [
    'def two_sum(nums, target):',
    '    seen = {}',
    '    for i in range(len(nums)):',
    '        for j in range(i, len(nums)):',
    '            if nums[i] + nums[j] == target:',
    '                return [i, j]',
    '    return None',
    ...Array.from({length: 27}, (_, n) => `filler_${n + 1} = ${n + 1}`),
    'def main():',
    '    print(two_sum([2, 7, 11, 15], 9))',
    ...Array.from({length: 4}, (_, n) => `tail_${n + 1} = ${n + 1}`),
].join('\n');
