python3 - <<'EOF'
code = open("carrier.py").read()
code = code.replace("""    status, body = call(parcel)
""", """    for attempt in range(4):
        if attempt:
            sleep(7)
        status, body = call(parcel)
        if status != 429:
            break
    else:
        raise CarrierBusy(parcel)
""")
open("carrier.py", "w").write(code)
EOF
