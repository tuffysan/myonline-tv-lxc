package ink.nilsson.myonlinetv

import android.content.Intent
import android.os.Bundle
import android.view.View
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.widget.doAfterTextChanged
import androidx.recyclerview.widget.LinearLayoutManager
import ink.nilsson.myonlinetv.databinding.ActivityBrowseBinding
import org.json.JSONArray
import java.time.Instant
import java.time.ZoneId
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread

class BrowseActivity : AppCompatActivity() {
    private lateinit var b:ActivityBrowseBinding
    private val api=MyOnlineApi()
    private val adapter=TvItemAdapter { openItem(it) }
    private lateinit var server:String
    private lateinit var mode:String
    private var providers=emptyList<TvProvider>()
    private var provider:TvProvider?=null
    private var categories=emptyList<TvCategory>()
    private var categoryId=""
    private var group=""
    private var window=GuideWindow.NOW
    private var allRows=emptyList<TvItem>()
    private var loaded=false
    private var guideMessage=""
    private val generation=AtomicLong()
    private var opening=false

    private val tvChannels get()=mode=="live"||mode=="guide"
    private fun current(g:Long)=generation.get()==g&&!isFinishing&&!isDestroyed

    override fun onCreate(savedInstanceState:Bundle?) {
        super.onCreate(savedInstanceState)
        b=ActivityBrowseBinding.inflate(layoutInflater);setContentView(b.root)
        server=intent.getStringExtra("server") ?: return finish()
        mode=intent.getStringExtra("mode") ?: "live"
        b.title.text=when(mode){"live"->"Live TV";"guide"->"Programme guide";"movies"->"Movies";else->"Series"}
        b.list.layoutManager=LinearLayoutManager(this)
        b.list.adapter=adapter
        b.searchInput.hint=if(tvChannels)"Search channels or programmes" else "Search titles"
        b.searchInput.doAfterTextChanged { if(loaded)filterRows() }
        b.sourceButton.visibility=View.VISIBLE;b.sourceButton.setOnClickListener{chooseSource()}
        b.filterButton.visibility=View.VISIBLE;b.filterButton.setOnClickListener{chooseFilter()}
        b.windowButton.visibility=if(mode=="guide") View.VISIBLE else View.GONE
        b.windowButton.setOnClickListener{chooseWindow()}
        b.retryButton.visibility=View.VISIBLE;b.retryButton.text="Refresh";b.retryButton.setOnClickListener{load(true)}
        load()
    }

    override fun onResume(){super.onResume();opening=false;if(loaded)filterRows()}
    override fun onDestroy(){generation.incrementAndGet();super.onDestroy()}

    private fun load(refresh:Boolean=false) {
        val g=generation.incrementAndGet()
        val wantedProvider=provider?.id
        val wantedCategory=categoryId
        val selectedWindow=window
        loaded=false;opening=false;guideMessage=""
        b.status.text=if(tvChannels)"Loading channels…" else "Loading catalogue…"
        b.searchInput.isEnabled=false;b.filterButton.isEnabled=false
        b.sourceButton.isEnabled=providers.isNotEmpty()
        allRows=emptyList();adapter.replace(emptyList())
        thread {
            try {
                val choices=TvJson.providers(api.providers(server)).filter{tvChannels||it.type.equals("xtream",true)}
                val chosen=choices.firstOrNull{it.id==wantedProvider} ?: choices.firstOrNull()
                    ?: throw IllegalStateException(if(tvChannels)"No IPTV source configured." else "Movies and series require an Xtream source.")
                runOnUiThread {
                    if(current(g)){providers=choices;provider=chosen;b.sourceButton.text=chosen.name;b.sourceButton.isEnabled=true}
                }
                if(tvChannels) {
                    val channels=api.visibleChannels(server,chosen.id)
                    if(!current(g))return@thread
                    val now=Instant.now();val zone=ZoneId.systemDefault()
                    val first=if(mode=="guide")GuideModel.rows(channels,emptyList(),selectedWindow,now,zone,"Loading programme information…") else channels
                    runOnUiThread {
                        if(current(g)){guideMessage=if(mode=="guide")"Loading EPG…" else "";showRows(first,true)}
                    }
                    if(mode=="guide") {
                        val outcome=runCatching { TvJson.programmes(api.epg(server,chosen.id,selectedWindow.start(now,zone),selectedWindow.hours,refresh)) }
                        if(!current(g))return@thread
                        val hint=if(outcome.isFailure)"Programme information unavailable" else "No programme information available"
                        val rows=GuideModel.rows(channels,outcome.getOrDefault(emptyList()),selectedWindow,now,zone,hint)
                        runOnUiThread {
                            if(current(g)){
                                guideMessage=if(outcome.isFailure)"EPG unavailable · Channels can still be played · Refresh to retry" else ""
                                showRows(rows,false)
                            }
                        }
                    }
                } else {
                    val cats=TvJson.categories(api.categories(server,chosen.id,mode))
                    val selected=cats.firstOrNull{it.id==wantedCategory} ?: cats.firstOrNull()
                    runOnUiThread { if(current(g)){
                        categories=cats;categoryId=selected?.id.orEmpty();b.filterButton.text=selected?.name?:"No categories";b.filterButton.isEnabled=cats.isNotEmpty()
                    } }
                    val rows=if(selected==null)emptyList() else if(mode=="movies")parseMovies(api.movies(server,chosen.id,selected.id)) else parseSeries(api.series(server,chosen.id,selected.id))
                    runOnUiThread { if(current(g))showRows(rows,true) }
                }
            }catch(e:Exception) {
                runOnUiThread {
                    if(current(g)){
                        b.status.text=if(e.message=="HTTP 401")"Session expired. Return to Home and reconnect." else "Could not load items: ${e.message}"
                        b.retryButton.requestFocus()
                    }
                }
            }
        }
    }
    private fun showRows(rows:List<TvItem>,focus:Boolean) {
        allRows=rows;loaded=true;b.searchInput.isEnabled=true
        if(tvChannels) {
            if(group.isNotEmpty()&&rows.none{it.group==group})group=""
            b.filterButton.text=group.ifBlank{"All groups"};b.filterButton.isEnabled=true
            b.windowButton.text=window.label
        }
        filterRows()
        if(focus&&rows.isNotEmpty())b.list.post{b.list.layoutManager?.scrollToPosition(0);b.list.getChildAt(0)?.requestFocus()}
    }
    private fun filterRows() {
        val query=b.searchInput.text.toString()
        val visible=allRows.filter{(!tvChannels||group.isEmpty()||it.group==group)&&GuideModel.matches(it,query)}
        adapter.replace(visible)
        val count=when{allRows.isEmpty()->"No items available";visible.isEmpty()->"No matching items";else->"${visible.size} of ${allRows.size} ${if(tvChannels)"channels" else "titles"}"}
        b.status.text=listOf(count,guideMessage).filter{it.isNotBlank()}.joinToString("  ·  ")
    }
    private fun chooseSource() {
        if(providers.isEmpty())return
        val choices=providers
        AlertDialog.Builder(this).setTitle("Choose source").setSingleChoiceItems(choices.map{it.name}.toTypedArray(),choices.indexOfFirst{it.id==provider?.id}){d,i->
            d.dismiss();provider=choices[i];group="";categoryId="";b.searchInput.text.clear();load()
        }.setNegativeButton("Cancel",null).show()
    }
    private fun chooseFilter() {
        if(tvChannels){
            val groups=listOf("")+allRows.map{it.group}.filter{it.isNotBlank()}.distinct().sortedBy{it.lowercase()}
            AlertDialog.Builder(this).setTitle("Channel group").setSingleChoiceItems(groups.map{it.ifBlank{"All groups"}}.toTypedArray(),groups.indexOf(group)){d,i->
                d.dismiss();group=groups[i];b.filterButton.text=group.ifBlank{"All groups"};filterRows()
            }.setNegativeButton("Cancel",null).show()
        }else if(categories.isNotEmpty()){
            val choices=categories
            AlertDialog.Builder(this).setTitle("Choose category").setSingleChoiceItems(choices.map{it.name}.toTypedArray(),choices.indexOfFirst{it.id==categoryId}){d,i->
                d.dismiss();categoryId=choices[i].id;b.searchInput.text.clear();load()
            }.setNegativeButton("Cancel",null).show()
        }
    }
    private fun chooseWindow() {
        val windows=GuideWindow.entries
        AlertDialog.Builder(this).setTitle("Programme time").setSingleChoiceItems(windows.map{it.label}.toTypedArray(),window.ordinal){d,i->
            d.dismiss();window=windows[i];b.windowButton.text=window.label;load()
        }.setNegativeButton("Cancel",null).show()
    }
    private fun parseMovies(a:JSONArray)=TvJson.objects(a).map{
        TvItem(id=it.optString("id"),title=it.optString("name"),subtitle=listOf(it.optString("year"),it.optString("genre")).filter(String::isNotBlank).joinToString(" · "),image=it.optString("poster"),kind="movie")
    }
    private fun parseSeries(a:JSONArray)=TvJson.objects(a).map{
        TvItem(id=it.optString("id"),title=it.optString("name"),subtitle=listOf(it.optString("year"),it.optString("genre")).filter(String::isNotBlank).joinToString(" · "),image=it.optString("poster"),kind="series")
    }
    private fun openItem(item:TvItem) {
        val chosen=provider?:return
        if(opening||!loaded)return
        when(item.kind){
            "live","guide"->{
                opening=true
                startActivity(Intent(this,PlayerActivity::class.java).putExtra("server",server).putExtra("providerId",chosen.id)
                    .putExtra("channelKey",item.key).putExtra("title",item.title))
            }
            "movie"->{
                opening=true;val g=generation.get();b.status.text="Opening ${item.title}…"
                thread {
                    try {
                        val token=api.movieToken(server,chosen.id,item.id).optString("playToken")
                        require(token.isNotBlank()){"No playback token"}
                        runOnUiThread{if(current(g))startActivity(Intent(this,PlayerActivity::class.java).putExtra("server",server)
                            .putExtra("title",item.title).putExtra("url",api.proxyUrl(server,token)))}
                    }catch(e:Exception){runOnUiThread{if(current(g)){opening=false;b.status.text="Playback error: ${e.message}"}}}
                }
            }
            "series"->startActivity(Intent(this,SeriesActivity::class.java).putExtra("server",server).putExtra("providerId",chosen.id)
                .putExtra("seriesId",item.id).putExtra("title",item.title))
        }
    }
}
