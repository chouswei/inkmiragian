<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE eagle SYSTEM "eagle.dtd">
<!-- Made up by hand for tests: a small inverter and LED circuit on two sheets. -->
<eagle version="9.7.0">
<drawing>
<schematic xreflabel="%F%N/%S.%C%R" xrefpart="/%S.%C%R">
<libraries>
<library name="demo-passive">
<symbols>
<symbol name="RES">
<wire x1="-2.54" y1="0" x2="2.54" y2="0" width="0.254" layer="94"/>
<pin name="1" x="-5.08" y="0" direction="pas"/>
<pin name="2" x="5.08" y="0" direction="pas" rot="R180"/>
</symbol>
<symbol name="LED">
<pin name="A" x="-5.08" y="0" direction="pas"/>
<pin name="C" x="5.08" y="0" direction="pas" rot="R180"/>
</symbol>
</symbols>
<devicesets>
<deviceset name="RES" prefix="R">
<gates><gate name="G$1" symbol="RES" x="0" y="0"/></gates>
<devices>
<device name="0603" package="R0603">
<connects>
<connect gate="G$1" pin="1" pad="1"/>
<connect gate="G$1" pin="2" pad="2"/>
</connects>
<technologies><technology name=""/></technologies>
</device>
</devices>
</deviceset>
<deviceset name="LED" prefix="D">
<gates><gate name="G$1" symbol="LED" x="0" y="0"/></gates>
<devices>
<device name="0805" package="LED0805">
<connects>
<connect gate="G$1" pin="A" pad="A"/>
<connect gate="G$1" pin="C" pad="K"/>
</connects>
<technologies><technology name=""/></technologies>
</device>
</devices>
</deviceset>
</devicesets>
</library>
<library name="demo-logic">
<symbols>
<symbol name="INV">
<pin name="I" x="-5.08" y="0" direction="in"/>
<pin name="O" x="5.08" y="0" direction="out" rot="R180"/>
</symbol>
<symbol name="PWR">
<pin name="VCC" x="0" y="5.08" direction="pwr"/>
<pin name="VSS" x="0" y="-5.08" direction="pwr"/>
</symbol>
</symbols>
<devicesets>
<deviceset name="DUALINV" prefix="U">
<gates>
<gate name="A" symbol="INV" x="0" y="0"/>
<gate name="B" symbol="INV" x="0" y="10.16"/>
<gate name="P" symbol="PWR" x="10.16" y="0"/>
</gates>
<devices>
<device name="" package="SOT23-6">
<connects>
<connect gate="A" pin="I" pad="1"/>
<connect gate="A" pin="O" pad="6"/>
<connect gate="B" pin="I" pad="3"/>
<connect gate="B" pin="O" pad="4"/>
<connect gate="P" pin="VCC" pad="5"/>
<connect gate="P" pin="VSS" pad="2"/>
</connects>
<technologies><technology name=""/></technologies>
</device>
</devices>
</deviceset>
</devicesets>
</library>
<library name="demo-supply">
<symbols>
<symbol name="GND">
<pin name="GND" x="0" y="2.54" direction="sup" rot="R270"/>
</symbol>
</symbols>
<devicesets>
<deviceset name="GND" prefix="GND">
<gates><gate name="1" symbol="GND" x="0" y="0"/></gates>
<devices><device name=""><technologies><technology name=""/></technologies></device></devices>
</deviceset>
</devicesets>
</library>
</libraries>
<classes><class number="0" name="default" width="0" drill="0"/></classes>
<parts>
<part name="R1" library="demo-passive" deviceset="RES" device="0603" value="1k">
<attribute name="TOLERANCE" value="1%"/>
</part>
<part name="R2" library="demo-passive" deviceset="RES" device="0603" value="10k"/>
<part name="R3" library="demo-passive" deviceset="RES" device="0603" value="330"/>
<part name="D1" library="demo-passive" deviceset="LED" device="0805" value="green"/>
<part name="U1" library="demo-logic" deviceset="DUALINV" device=""/>
<part name="GND1" library="demo-supply" deviceset="GND" device=""/>
</parts>
<sheets>
<sheet>
<description>Input side &amp; indicator</description>
<plain><text x="1.27" y="1.27" size="1.778" layer="97">made-up demo</text></plain>
<instances>
<instance part="R1" gate="G$1" x="10.16" y="50.8" smashed="yes">
<attribute name="NAME" x="10.16" y="53.34" size="1.778" layer="95"/>
</instance>
<instance part="R2" gate="G$1" x="50.8" y="50.8"/>
<instance part="D1" gate="G$1" x="66.04" y="50.8" rot="R90"/>
<instance part="U1" gate="A" x="30.48" y="50.8"/>
<instance part="U1" gate="P" x="30.48" y="25.4"/>
<instance part="GND1" gate="1" x="66.04" y="25.4"/>
</instances>
<busses></busses>
<nets>
<net name="IN" class="0">
<segment>
<pinref part="R1" gate="G$1" pin="2"/>
<wire x1="15.24" y1="50.8" x2="25.4" y2="50.8" width="0.1524" layer="91"/>
<pinref part="U1" gate="A" pin="I"/>
<label x="17.78" y="50.8" size="1.778" layer="95"/>
</segment>
</net>
<net name="LINK" class="0">
<segment>
<pinref part="U1" gate="A" pin="O"/>
<pinref part="R2" gate="G$1" pin="1"/>
<wire x1="35.56" y1="50.8" x2="45.72" y2="50.8" width="0.1524" layer="91"/>
<junction x="40.64" y="50.8"/>
<label x="40.64" y="55.88" size="1.778" layer="95" xref="yes"/>
</segment>
</net>
<net name="LED" class="0">
<segment>
<pinref part="R2" gate="G$1" pin="2"/>
<pinref part="D1" gate="G$1" pin="A"/>
<wire x1="55.88" y1="50.8" x2="66.04" y2="45.72" width="0.1524" layer="91"/>
</segment>
</net>
<net name="GND" class="0">
<segment>
<pinref part="D1" gate="G$1" pin="C"/>
<pinref part="GND1" gate="1" pin="GND"/>
<wire x1="66.04" y1="55.88" x2="66.04" y2="27.94" width="0.1524" layer="91"/>
</segment>
<segment>
<pinref part="U1" gate="P" pin="VSS"/>
<wire x1="30.48" y1="20.32" x2="30.48" y2="15.24" width="0.1524" layer="91"/>
</segment>
</net>
</nets>
</sheet>
<sheet>
<description>Output side</description>
<plain></plain>
<instances>
<instance part="U1" gate="B" x="30.48" y="50.8"/>
<instance part="R3" gate="G$1" x="30.48" y="30.48"/>
</instances>
<busses>
<bus name="D[0..1]"><segment><wire x1="0" y1="0" x2="10.16" y2="0" width="0.762" layer="92"/></segment></bus>
</busses>
<nets>
<net name="LINK" class="0">
<segment>
<pinref part="U1" gate="B" pin="I"/>
<pinref part="R3" gate="G$1" pin="1"/>
<wire x1="25.4" y1="50.8" x2="25.4" y2="30.48" width="0.1524" layer="91"/>
<label x="20.32" y="50.8" size="1.778" layer="95" xref="yes"/>
</segment>
</net>
<net name="OUT" class="0">
<segment>
<pinref part="U1" gate="B" pin="O"/>
<wire x1="35.56" y1="50.8" x2="45.72" y2="50.8" width="0.1524" layer="91"/>
<label x="45.72" y="50.8" size="1.778" layer="95"/>
</segment>
</net>
</nets>
</sheet>
</sheets>
</schematic>
</drawing>
</eagle>
