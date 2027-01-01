const $ = selector => document.querySelector(selector);
const select = $("select"), output = $("pre"), button = $("button");
async function load(){
  try {
    const names = await (await fetch("/functions")).json();
    for(const name of names) select.add(new Option(name,name));
    if(!names.includes("counter")) $("p").textContent="Each run uses a fresh Linux guest.";
    if(names.length===1 && names[0]==="python") $("textarea").value='{"value":21}';
    button.disabled=false;
    $("#status").textContent="Connected";
  } catch {
    $("#status").textContent="Cannot load functions";
  }
}
$("form").onsubmit=async event=>{
  event.preventDefault();
  button.disabled=true;
  output.textContent="Running…";
  $("#stats").textContent="";
  $("#mode").textContent=select.value;
  try{
    const response=await fetch("/invoke",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({function:select.value,stdin:$("textarea").value})});
    if(!response.ok) throw new Error(String(response.status));
    const result=await response.json();
    $("#stats").textContent=[result.warm?"Warm":"Cold",(result.timingUs.total/1000).toFixed(1)+" ms","Exit "+result.exitCode].join(" · ");
    output.textContent=result.stdout+(result.stderr?"\n"+result.stderr:"")||"(no output)";
  }catch(error){
    output.textContent="Request failed ("+error.message+")";
  }finally{button.disabled=false}
};
load();
