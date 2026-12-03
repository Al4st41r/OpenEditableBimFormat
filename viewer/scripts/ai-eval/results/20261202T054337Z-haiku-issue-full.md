| bundle | task | model | guide | pass | tools | guide reads | rejected | input | output | cache read | cache write | cost US$ | time s | failed checks |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| terraced-house | rename | claude-haiku-5-5 | full | yes | 3 | 0 | 1 | 8 | 635 | 41,158 | 1,618 | 0.001 | 5 |  |
| terraced-house | height | claude-haiku-5-5 | full | yes | 8 | 0 | 1 | 8 | 1,931 | 44,083 | 4,306 | 0.002 | 10 |  |
| terraced-house | swap-profile | claude-haiku-5-5 | full | yes | 4 | 0 | 0 | 8 | 792 | 42,172 | 2,296 | 0.001 | 6 |  |
| terraced-house | add-wall | claude-haiku-5-5 | full | yes | 5 | 0 | 0 | 6 | 954 | 32,023 | 3,345 | 0.001 | 6 |  |
| terraced-house | delete | claude-haiku-5-5 | full | no | 7 | 0 | 1 | 8 | 1,217 | 44,195 | 3,765 | 0.002 | 8 | element file deleted; model.json elements no longer lists element-wall-east-gf; hierarchy no longer lists element-wall-east-gf; no junction still names it |
| nmb-two-storey | rename | claude-haiku-5-5 | full | yes | 3 | 0 | 1 | 8 | 679 | 54,044 | 16,493 | 0.004 | 5 |  |
| nmb-two-storey | height | claude-haiku-5-5 | full | yes | 10 | 0 | 0 | 10 | 2,293 | 101,220 | 8,999 | 0.004 | 12 |  |
| nmb-two-storey | swap-profile | claude-haiku-5-5 | full | yes | 4 | 0 | 0 | 6 | 1,325 | 53,187 | 3,876 | 0.002 | 7 |  |
| nmb-two-storey | add-wall | claude-haiku-5-5 | full | no | 5 | 0 | 0 | 6 | 894 | 55,161 | 8,925 | 0.003 | 6 | path z in 2.9 to 3 |
| nmb-two-storey | delete | claude-haiku-5-5 | full | yes | 4 | 0 | 0 | 8 | 742 | 75,522 | 7,874 | 0.003 | 6 |  |

8 of 10 passed; total cost US$ 0.02; write calls 15, validation time median 12 ms, max 30 ms.
