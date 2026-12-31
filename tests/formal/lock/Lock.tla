-------------------------------- MODULE Lock --------------------------------
\* tools/lib/lock.mjs の acquireLock と releaseLock。
\* 一つの操作は、コードの中の一回の読み、書き、または排他の取得に当たる。
\* 照らしたコードと、調べていないことは README.md にある。
EXTENDS Naturals, FiniteSets

CONSTANTS Procs,   \* 同時に動くプロセス
          Stale,   \* 始めに、終わったプロセスの古いロックがあるか
          Crash    \* プロセスが途中で終わることがあるか

Old == "old"       \* 古いロックを残して終わったプロセス
None == "none"     \* ロックのファイルが無い、または、排他を誰も持っていない

VARIABLES lock,    \* ロックのファイルに書かれた持ち主。名前の付け替えで置くので、書きかけの中身は現れない
          mutex,   \* SQLite の排他（BEGIN EXCLUSIVE）を持つプロセス
          pc,      \* 各プロセスの次の操作
          seen     \* 各プロセスが読んだ持ち主

vars == <<lock, mutex, pc, seen>>

Init == /\ lock = IF Stale THEN Old ELSE None
        /\ mutex = None
        /\ pc = [p \in Procs |-> "begin"]
        /\ seen = [p \in Procs |-> None]

Goto(p, l) == pc' = [pc EXCEPT ![p] = l]
Alive(v) == v \in Procs /\ pc[v] # "dead"

\* BEGIN EXCLUSIVE。ほかのプロセスが排他を持つ間は進めない
Begin(p) == /\ pc[p] = "begin"
            /\ mutex = None
            /\ mutex' = p
            /\ Goto(p, "read")
            /\ UNCHANGED <<lock, seen>>

\* 待つ時間の上限を超えると、BEGIN EXCLUSIVE は例外を投げ、ロックを取らずに終わる
Timeout(p) == /\ pc[p] = "begin"
              /\ mutex # None
              /\ Goto(p, "refused")
              /\ UNCHANGED <<lock, mutex, seen>>

\* holder(lockFile)
Read(p) == /\ pc[p] = "read"
           /\ seen' = [seen EXCEPT ![p] = lock]
           /\ Goto(p, "check")
           /\ UNCHANGED <<lock, mutex>>

\* alive(...)。持ち主が生きていれば、偽を返すことが決まる
Check(p) == /\ pc[p] = "check"
            /\ Goto(p, IF Alive(seen[p]) THEN "giveup" ELSE "replace")
            /\ UNCHANGED <<lock, mutex, seen>>

\* renameSync。自分の pid を書いたファイルを、ロックの名前に置き換える
Replace(p) == /\ pc[p] = "replace"
              /\ lock' = p
              /\ Goto(p, "close")
              /\ UNCHANGED <<mutex, seen>>

\* finally の db.close()。排他を外してから、acquireLock が真か偽を返す
Close(p) == /\ pc[p] \in {"close", "giveup"}
            /\ mutex' = None
            /\ Goto(p, IF pc[p] = "close" THEN "holding" ELSE "refused")
            /\ UNCHANGED <<lock, seen>>

\* releaseLock の、読んで比べるところと、消すところ。排他は取らない
RelRead(p) == /\ pc[p] = "holding"
              /\ Goto(p, IF lock = p THEN "relremove" ELSE "done")
              /\ UNCHANGED <<lock, mutex, seen>>
RelRemove(p) == /\ pc[p] = "relremove"
                /\ lock' = None
                /\ Goto(p, "done")
                /\ UNCHANGED <<mutex, seen>>

\* 途中で終わる。持っていた排他は OS が外し、ロックのファイルは残る
Die(p) == /\ Crash
          /\ pc[p] \notin {"refused", "done", "dead"}
          /\ mutex' = IF mutex = p THEN None ELSE mutex
          /\ Goto(p, "dead")
          /\ UNCHANGED <<lock, seen>>

Next == \E p \in Procs : \/ Begin(p) \/ Timeout(p) \/ Read(p) \/ Check(p) \/ Replace(p) \/ Close(p)
                         \/ RelRead(p) \/ RelRemove(p) \/ Die(p)

Spec == Init /\ [][Next]_vars

\* 約束：同時に二つのプロセスが持ち主にならない
MutualExclusion == Cardinality({p \in Procs : pc[p] = "holding"}) <= 1

\* 確かめ：誰も途中で終わらず、全員が取り終えたのに、一度も取れなかったことは無い
SomeoneTakes == Crash \/ ~\A p \in Procs : pc[p] = "refused"
=============================================================================
